// The same tools and per-task approval flow are used on every desktop.
module.exports = process.platform === 'win32'
  ? require('./hands-win32')
  : require('./hands-native')();
