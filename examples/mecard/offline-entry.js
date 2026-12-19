import { registerOffline } from 'offline-shell/client';

function showOfflineStatus(message) {
  const status = document.createElement('div');
  status.setAttribute('role', 'status');
  status.className = 'offline-status';
  status.textContent = message;
  document.body.append(status);
}

registerOffline({ workerUrl: './sw.js' }).then(status => {
  if (status.ready) return;
  if (status.reason === 'unsupported') {
    showOfflineStatus('Offline setup requires a supported browser and HTTPS.');
  } else if (status.reason === 'missing') {
    showOfflineStatus('Offline files are incomplete. Clear this site’s data while online, then reload.');
  } else {
    showOfflineStatus('Offline setup failed. Reconnect and reload to try again.');
  }
}).catch(() => {
  showOfflineStatus('Offline setup failed. Reconnect and reload to try again.');
});
