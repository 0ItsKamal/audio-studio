const { app, BrowserWindow, ipcMain, dialog, Menu } = require('electron')
const path = require('path')
const fs = require('fs')

let win

function createWindow() {
  win = new BrowserWindow({
    width: 1100,
    height: 750,
    minWidth: 800,
    minHeight: 600,
    backgroundColor: '#111827',
    titleBarStyle: 'hiddenInset',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  })
  win.loadFile(path.join(__dirname, 'src', 'index.html'))
}

// ---- IPC handlers ----

ipcMain.handle('open-file', async () => {
  const result = await dialog.showOpenDialog(win, {
    filters: [
      { name: 'Audio', extensions: ['mp3', 'wav', 'flac', 'aac', 'm4a', 'ogg', 'wma', 'webm'] },
    ],
    properties: ['openFile'],
  })
  if (result.canceled || !result.filePaths.length) return null
  const filePath = result.filePaths[0]
  const buffer = fs.readFileSync(filePath)
  return {
    buffer: buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength),
    name: path.basename(filePath),
  }
})

ipcMain.handle('save-file', async (_e, { data, defaultName }) => {
  const ext = path.extname(defaultName).replace('.', '').toUpperCase()
  const result = await dialog.showSaveDialog(win, {
    defaultPath: defaultName,
    filters: [{ name: ext, extensions: [ext.toLowerCase()] }],
  })
  if (result.canceled) return false
  fs.writeFileSync(result.filePath, Buffer.from(data))
  return true
})

// ---- Menu ----

function buildMenu() {
  const isMac = process.platform === 'darwin'
  const template = [
    ...(isMac ? [{ role: 'appMenu' }] : []),
    {
      label: 'File',
      submenu: [
        { label: 'Open Audio…', accelerator: 'CmdOrCtrl+O', click: () => win.webContents.send('menu', 'open') },
        { label: 'Record', accelerator: 'CmdOrCtrl+R', click: () => win.webContents.send('menu', 'record') },
        { type: 'separator' },
        { label: 'Export…', accelerator: 'CmdOrCtrl+E', click: () => win.webContents.send('menu', 'export') },
        { type: 'separator' },
        isMac ? { role: 'close' } : { role: 'quit' },
      ],
    },
    {
      label: 'Edit',
      submenu: [
        { label: 'Trim to Selection', accelerator: 'CmdOrCtrl+T', click: () => win.webContents.send('menu', 'trim') },
        { label: 'Delete Selection', accelerator: 'Delete', click: () => win.webContents.send('menu', 'cut') },
        { type: 'separator' },
        { label: 'Voice Enhance', accelerator: 'CmdOrCtrl+Shift+E', click: () => win.webContents.send('menu', 'enhance') },
      ],
    },
    { role: 'viewMenu' },
  ]
  Menu.setApplicationMenu(Menu.buildFromTemplate(template))
}

// ---- Lifecycle ----

app.whenReady().then(() => {
  // macOS: request microphone permission early so the recorder works
  if (process.platform === 'darwin') {
    const { systemPreferences } = require('electron')
    if (systemPreferences.getMediaAccessStatus('microphone') !== 'granted') {
      systemPreferences.askForMediaAccess('microphone')
    }
  }

  buildMenu()
  createWindow()
  app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow() })
})

app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit() })
