import lib from 'electron-updater';
import { AppError, endpoint } from './core.js';

export class Updates {
  constructor({ installed, defaultUrl, emit }) {
    this.updater = lib.autoUpdater;
    this.installed = installed;
    this.defaultUrl = defaultUrl;
    this.state = { phase: installed ? 'idle' : 'unavailable' };
    const updater = this.updater;
    updater.logger = null;
    updater.autoDownload = false;
    updater.autoInstallOnAppQuit = false;
    updater.on('error', () => this.set('error'));
    updater.on('update-not-available', () => this.set('current'));
    updater.on('update-available', value => this.set('available', { version: value.version }));
    updater.on('download-progress', ({ percent }) => this.set('downloading', { percent: Math.floor(percent) }));
    updater.on('update-downloaded', value => this.set('ready', { version: value.version }));
    this.emit = emit;
  }

  set(phase, extra = {}) {
    this.state = { phase, ...extra };
    this.emit({ type: 'updater', value: this.state });
  }

  async action(action, configured) {
    if (!this.installed) throw new AppError('updateUnavailable');
    if (action === 'check') {
      if (['checking', 'downloading'].includes(this.state.phase)) throw new AppError('updateBusy');
      if (!configured && !this.defaultUrl) throw new AppError('updateFeed');
      const url = endpoint(configured || this.defaultUrl);
      if (new URL(url).protocol !== 'https:') throw new AppError('invalidUrl');
      this.updater.setFeedURL({ provider: 'generic', url });
      this.set('checking');
      try { await this.updater.checkForUpdates(); }
      catch { this.set('error'); throw new AppError('updateFailed'); }
    } else if (action === 'download' && this.state.phase === 'available') {
      this.set('downloading', { percent: 0 });
      try { await this.updater.downloadUpdate(); }
      catch { this.set('error'); throw new AppError('updateFailed'); }
    } else if (action === 'install' && this.state.phase === 'ready') {
      this.updater.quitAndInstall(false, true);
    } else throw new AppError('updateFailed');
    return this.state;
  }
}
