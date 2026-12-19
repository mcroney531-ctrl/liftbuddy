// Browser + device under test, from the environment (used by CI's matrix):
//   LB_BROWSER = chromium | webkit        (default chromium)
//   LB_DEVICE  = a Playwright device name, e.g. "Pixel 7", "iPhone 14" (default: 390×844 viewport)
const pw = require('playwright');
const name = process.env.LB_BROWSER || 'chromium';
if (!['chromium', 'webkit', 'firefox'].includes(name)) throw new Error('LB_BROWSER must be chromium, webkit or firefox');
const deviceName = process.env.LB_DEVICE || '';
const device = deviceName ? pw.devices[deviceName] : null;
if (deviceName && !device) throw new Error(`Unknown Playwright device: ${deviceName}`);
module.exports = {
  label: `${name}${deviceName ? ` / ${deviceName}` : ''}`,
  launch: () => pw[name].launch(),
  contextOptions: extra => ({ ...(device || { viewport: { width: 390, height: 844 } }), ...extra }),
};
