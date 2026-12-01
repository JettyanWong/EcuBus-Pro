// Renderer-only build: retain the Portable release's native modules/main process.
import config from './electron.vite.config'
export default { renderer: (config as any).renderer }
