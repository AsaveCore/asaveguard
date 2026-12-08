/* ------------------------------------------------------------------ */
/*  Plugin registry — capability report for the modular QA platform    */
/* ------------------------------------------------------------------ */
/*  Purely informational: reports which extension modules are present  */
/*  and ready. Nothing here gates or changes the existing web engine.  */
/* ------------------------------------------------------------------ */

import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const hasPkg = (name) => {
  try {
    require.resolve(name);
    return true;
  } catch {
    return false;
  }
};

export function moduleStatuses() {
  const wdio = hasPkg('webdriverio');
  const mockttp = hasPkg('mockttp');
  return [
    {
      id: 'web-engine',
      name: 'Web Engine (Playwright)',
      description: 'Smoke/chaos crawling, overflow, JS crash, HTTP & console detection',
      status: 'ready',
      core: true
    },
    {
      id: 'network-chaos',
      name: 'Network Chaos (Mockttp MitM)',
      description: '503 / 504 / connection-reset / stall injection on save & submit calls',
      status: mockttp ? 'ready' : 'needs-dependency',
      core: false,
      installHint: mockttp ? null : 'npm install mockttp'
    },
    {
      id: 'canary',
      name: 'Canary Data Tracker',
      description: 'Input UI → request payload → read-back verification (anti silent data loss)',
      status: 'ready',
      core: false
    },
    {
      id: 'mobile',
      name: 'Native Mobile Engine (Appium 2)',
      description: '.apk (UiAutomator2) / .ipa (XCUITest) testing with logcat/syslog capture',
      status: wdio ? 'ready' : 'needs-dependency',
      core: false,
      installHint: wdio ? null : 'npm install webdriverio',
      note: wdio
        ? 'Also requires a running Appium 2 server + device/emulator (appium driver install uiautomator2).'
        : null
    },
    {
      id: 'dev-mode',
      name: 'Dev Mode (Technical Logs)',
      description: 'Developer-oriented report: failed endpoints, HTTP status, console/logcat, repro steps',
      status: 'ready',
      core: false
    }
  ];
}
