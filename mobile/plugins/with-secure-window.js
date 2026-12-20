// Blocks screenshots and screen recording on Android from the first frame.
// Sets FLAG_SECURE in MainActivity.onCreate, so the block no longer depends on
// the JS side reaching the activity in time.
const { withMainActivity } = require('expo/config-plugins');

const IMPORT = 'import android.view.WindowManager';
const MARK = 'WindowManager.LayoutParams.FLAG_SECURE';

module.exports = function withSecureWindow(config) {
  return withMainActivity(config, (cfg) => {
    let src = cfg.modResults.contents;
    if (cfg.modResults.language !== 'kt') {
      throw new Error('with-secure-window: MainActivity must be Kotlin');
    }
    if (src.includes(MARK)) return cfg;

    if (!src.includes(IMPORT)) {
      src = src.replace(/^(package [^\n]+\n)/, `$1\n${IMPORT}\n`);
    }
    const call = /super\.onCreate\([^)]*\)/;
    if (!call.test(src)) {
      throw new Error('with-secure-window: super.onCreate not found in MainActivity');
    }
    src = src.replace(
      call,
      (m) => `${m}\n    window.setFlags(${MARK}, ${MARK})`,
    );
    cfg.modResults.contents = src;
    return cfg;
  });
};
