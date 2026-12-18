"""Graphics card busy (ROADMAP T14.3): before a cleaning, is there room on the card? When another program holds most
of its memory, the cleaning would fail with "CUDA out of memory" (or crawl, when Windows moves memory out to the PC's
own), so Naqi says so in plain words instead, naming the programs that hold the card.
Windows lets programs ask for more than the card has and moves idle memory out and back, so the card's "free"
number alone says little once it is low (measured 2026-12-18: a program holding 3.6 GB showed as 2.1 GB on the card
while Naqi's models were in, and Naqi's 3.5 GB looked free). So when the card has less free than a cleaning needs,
Windows' "GPU Process Memory" counters ("Total Committed") decide: what every other program holds on this card, in or
out (nvidia-smi gives no per-program memory on Windows; "Dedicated Usage" counts the desktop's shared surfaces as
2.3 GB). The quick look costs about 1 ms, the counters about 0.1 s.
"""
import ctypes
import os
from ctypes import wintypes

# A cleaning's peak on the card (SPEC R23: 3.13 to 3.52 GB reserved by PyTorch, models included; old Naqi 3.6 GB),
# plus a margin for the card's own working space.
PEAK_MB = 3500
MARGIN_MB = 300
SHOWN_MB = 150   # a program using less than this is not named
MB = 2 ** 20
WINDOWS = {"dwm.exe", "csrss.exe", "system", "explorer.exe"}   # counted, never named (the desktop itself)


def check():
    """None when the card has room for a cleaning (or there is no card in use), else a plain-words message."""
    try:
        import torch
        if not torch.cuda.is_available():
            return None
        free, total = torch.cuda.mem_get_info()
        mine = torch.cuda.memory_reserved()
    except Exception:
        return None   # no answer from the card: the cleaning goes on as before
    if free >= (PEAK_MB + MARGIN_MB) * MB:
        return None   # room even without what Naqi holds already
    others = _others()
    if others is None:   # no counters: the card's own numbers decide
        return None if free + mine >= (PEAK_MB + MARGIN_MB) * MB else message(total - free - mine, total)
    held = sum(b for _, b in others)
    return None if total - held >= (PEAK_MB + MARGIN_MB) * MB else message(held, total, others)


def message(used, total, others=None):
    """used: bytes other programs hold on the card; others: [(name, bytes)], largest first."""
    # Short: Home's job card shows two lines (the whole text is in its tip and in Copy details)
    gb = lambda b: f"{max(0, b) / 2**30:.1f} GB"
    need = f"cleaning needs {gb(PEAK_MB * MB)} of its {gb(total)}"
    shown = [(os.path.splitext(n)[0] if n.lower().endswith(".exe") else n, b) for n, b in others or []
             if b >= SHOWN_MB * MB and n.lower() not in WINDOWS][:2]
    if not shown:
        return (f"Graphics card busy: other programs hold {gb(used)}, and {need}. "
                "Close games, video editors or AI programs and try again.")
    who = " and ".join(f"{n} ({gb(b)})" for n, b in shown)
    if any(n.startswith("another Naqi") for n, _ in shown):
        return f"Graphics card busy: {who} holds it, and {need}. Quit the other Naqi (tray icon > Quit) and try again."
    return f"Graphics card busy: {who} {'hold' if len(shown) > 1 else 'holds'} it, and {need}. Close it and try again."


def out_of_memory(ex):
    """True when an error is the card running out of memory."""
    s = f"{type(ex).__name__}: {ex}"
    return "OutOfMemoryError" in s or "out of memory" in s.lower()


def busy_text():
    """The plain-words message for a cleaning that ran out of the card's memory."""
    try:
        import torch
        free, total = torch.cuda.mem_get_info()
        others = _others()
        if others is None:
            return message(total - free - torch.cuda.memory_reserved(), total)
        return message(sum(b for _, b in others), total, others)
    except Exception:
        return "The graphics card ran out of memory. Close games, video editors or AI programs and try again."


def _others():
    """[(name, bytes)] other programs hold on the card Naqi uses, largest first; None when Windows cannot tell."""
    try:
        used = _committed()
    except Exception:
        return None
    own = os.getpid()
    # This card: the one where Naqi itself holds the most (its models are on it). A laptop has a second,
    # built-in graphics chip whose programs (the desktop, the browser) do not count.
    mine = [(b, luid) for (pid, luid), b in used.items() if pid == own]
    if not mine:
        return None
    card = max(mine)[1]
    names = _names()
    per = {}
    for (pid, luid), b in used.items():
        if luid == card and pid != own and b > 0:
            per[pid] = per.get(pid, 0) + b
    return sorted(((_label(pid, names), b) for pid, b in per.items()), key=lambda p: -p[1])


# Windows performance counters (PDH), read with ctypes so nothing is added to install

class _Value(ctypes.Structure):
    _fields_ = [("status", wintypes.DWORD), ("large", ctypes.c_longlong)]


class _Item(ctypes.Structure):
    _fields_ = [("name", wintypes.LPWSTR), ("value", _Value)]


def _committed():
    """{(pid, card luid): bytes the program holds on that card}."""
    pdh = ctypes.WinDLL("pdh")
    query, counter = ctypes.c_void_p(), ctypes.c_void_p()
    if pdh.PdhOpenQueryW(None, None, ctypes.byref(query)):
        raise OSError("no counters")
    try:
        if pdh.PdhAddEnglishCounterW(query, r"\GPU Process Memory(*)\Total Committed", None, ctypes.byref(counter)):
            raise OSError("no GPU counters")
        if pdh.PdhCollectQueryData(query):
            raise OSError("counters not read")
        size, count = wintypes.DWORD(0), wintypes.DWORD(0)
        PDH_FMT_LARGE = 0x400
        pdh.PdhGetFormattedCounterArrayW(counter, PDH_FMT_LARGE, ctypes.byref(size), ctypes.byref(count), None)
        buf = ctypes.create_string_buffer(max(1, size.value))
        if pdh.PdhGetFormattedCounterArrayW(counter, PDH_FMT_LARGE, ctypes.byref(size), ctypes.byref(count), buf):
            raise OSError("counters not read")
        items = ctypes.cast(buf, ctypes.POINTER(_Item))
        used = {}
        for i in range(count.value):
            parts = (items[i].name or "").split("_")   # pid_1234_luid_0x00000000_0x0001D2C5_phys_0
            if len(parts) < 5 or parts[0] != "pid" or items[i].value.status not in (0, 1):
                continue
            try:
                key = (int(parts[1]), parts[3] + "_" + parts[4])
            except ValueError:
                continue
            used[key] = used.get(key, 0) + max(0, items[i].value.large)
        return used
    finally:
        pdh.PdhCloseQuery(query)


class _Entry(ctypes.Structure):
    _fields_ = [("size", wintypes.DWORD), ("usage", wintypes.DWORD), ("pid", wintypes.DWORD),
                ("heap", ctypes.c_size_t), ("module", wintypes.DWORD), ("threads", wintypes.DWORD),
                ("parent", wintypes.DWORD), ("prio", ctypes.c_long), ("flags", wintypes.DWORD),
                ("exe", ctypes.c_wchar * 260)]


def _names():
    """{pid: exe name} of every process (also the ones Naqi may not open)."""
    k32 = ctypes.WinDLL("kernel32")
    k32.CreateToolhelp32Snapshot.restype = wintypes.HANDLE
    snap = k32.CreateToolhelp32Snapshot(0x2, 0)   # TH32CS_SNAPPROCESS
    out = {}
    if not snap or snap == wintypes.HANDLE(-1).value:
        return out
    try:
        e = _Entry()
        e.size = ctypes.sizeof(_Entry)
        ok = k32.Process32FirstW(snap, ctypes.byref(e))
        while ok:
            out[e.pid] = e.exe
            ok = k32.Process32NextW(snap, ctypes.byref(e))
    finally:
        k32.CloseHandle(snap)
    return out


def _label(pid, names):
    """A program's name for the message: "another Naqi" for a Naqi engine, else its file name."""
    exe = names.get(pid, "")
    if exe.lower() == "naqiengine.exe":
        return "another Naqi"
    if exe.lower().startswith("python"):
        try:
            import psutil   # in dev only; a dev Naqi's engine is python running server.py
            if any(a.endswith("server.py") for a in psutil.Process(pid).cmdline()):
                return "another Naqi (dev)"
        except Exception:
            pass
    return exe or f"a program (process {pid})"
