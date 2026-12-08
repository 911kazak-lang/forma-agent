import { BrowserWindow, session } from 'electron';
import { AppError, endpoint } from './core.js';

function isWeb(value) {
  try { return /^https?:$/.test(new URL(value).protocol) && !(new URL(value).username || new URL(value).password); }
  catch { return false; }
}

export class BrowserService {
  constructor(title) {
    this.title = title;
  }

  getWindow() {
    if (this.window && !this.window.isDestroyed()) return this.window;
    const partition = session.fromPartition('forma-browser');
    partition.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
    partition.setPermissionCheckHandler(() => false);
    const window = new BrowserWindow({
      title: this.title(), width: 1100, height: 780, minWidth: 430, autoHideMenuBar: true,
      backgroundColor: '#171a19',
      webPreferences: { session: partition, sandbox: true, contextIsolation: true, nodeIntegration: false, spellcheck: false }
    });
    window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    window.webContents.on('will-navigate', (event, url) => { if (!isWeb(url)) event.preventDefault(); });
    window.webContents.on('will-redirect', (event, url) => { if (!isWeb(url)) event.preventDefault(); });
    window.on('closed', () => { this.window = undefined; });
    this.window = window;
    return window;
  }

  async navigate(value) {
    const url = endpoint(value, { browser: true });
    const window = this.getWindow();
    let timer;
    try {
      await Promise.race([window.loadURL(url), new Promise((_, reject) => {
        timer = setTimeout(() => { if (!window.isDestroyed()) window.webContents.stop(); reject(new AppError('timedOut')); }, 25000);
      })]);
      return this.info();
    } catch (error) {
      throw error instanceof AppError ? error : new AppError('browserLoad');
    } finally { clearTimeout(timer); }
  }

  current() {
    if (!this.window || this.window.isDestroyed()) throw new AppError('browserMissing');
    return this.window.webContents;
  }

  info() {
    const contents = this.current();
    return { url: contents.getURL(), title: contents.getTitle() };
  }

  async control(operation, selector, value) {
    const contents = this.current();
    if (operation === 'focus') {
      this.window.show();
      this.window.focus();
      return this.info();
    }
    if (operation === 'back') {
      if (contents.navigationHistory.canGoBack()) contents.navigationHistory.goBack();
      return this.info();
    }
    if (operation === 'reload') {
      contents.reload();
      return this.info();
    }
    if (!['read', 'click', 'fill'].includes(operation) || typeof selector !== 'string' || selector.length > 600
      || (operation === 'fill' && (typeof value !== 'string' || value.length > 30000))) throw new AppError('browserSelector');
    function onPage(operation, selector, value) {
      let element;
      try { element = selector ? document.querySelector(selector) : document.body; } catch { return { error: 'browserSelector' }; }
      if (!element) return { error: 'browserElement' };
      if (operation === 'read') return { text: (element.innerText || element.textContent || '').trim().slice(0, 30000) };
      if (operation === 'click' && element instanceof HTMLElement) {
        element.scrollIntoView({ block: 'center' });
        element.click();
        return {};
      }
      if (operation === 'fill' && (element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement) && !element.disabled && !element.readOnly) {
        element.focus();
        const prototype = element instanceof HTMLInputElement ? HTMLInputElement.prototype : HTMLTextAreaElement.prototype;
        Object.getOwnPropertyDescriptor(prototype, 'value').set.call(element, value);
        element.dispatchEvent(new Event('input', { bubbles: true }));
        element.dispatchEvent(new Event('change', { bubbles: true }));
        return {};
      }
      return { error: 'browserSelector' };
    }
    let result;
    let timer;
    try {
      const args = JSON.stringify([operation, selector, value ?? '']);
      result = await Promise.race([
        contents.executeJavaScriptInIsolatedWorld(1001, [{ code: '(' + onPage.toString() + ')(...' + args + ')' }], true),
        new Promise((_, reject) => { timer = setTimeout(() => reject(new AppError('timedOut')), 10000); })
      ]);
    } catch (error) {
      throw error instanceof AppError ? error : new AppError('browserLoad');
    } finally { clearTimeout(timer); }
    if (!result || result.error) throw new AppError(result?.error || 'browserLoad');
    return { ...this.info(), ...result };
  }

  async capture() {
    return (await this.current().capturePage()).toPNG();
  }

  close() {
    if (this.window && !this.window.isDestroyed()) this.window.close();
  }
}
