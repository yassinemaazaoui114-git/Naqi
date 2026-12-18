import { contextBridge, ipcRenderer } from 'electron'

// The "Done" card's page (T14.7, src/main/notice.js): it gets the card to show and sends back what was clicked.
contextBridge.exposeInMainWorld('notice', {
  onCard: (fn) => ipcRenderer.on('notice-card', (_event, card) => fn(card)),
  onLeave: (fn) => ipcRenderer.on('notice-leave', () => fn()),
  act: (what) => ipcRenderer.send('notice-act', String(what)),   // 'play' | 'library' | 'later' | 'open' | 'folder'
  gone: () => ipcRenderer.send('notice-gone'),                    // closed, or its time ran out
  height: (h) => ipcRenderer.send('notice-height', Number(h))
})
