// Public destinations only. Local pages use the separate hosted preview.
window.openEcomSite = {
  appUrl: location.protocol === 'file:' || ['localhost', '127.0.0.1'].includes(location.hostname)
    ? '' : 'https://app-openecom.vexqo.dev',
  repositoryUrl: 'https://github.com/m3k3r1/openecom',
};
