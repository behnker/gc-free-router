(function() {
  try {
    var saved = localStorage.getItem('gascity:theme');
    if (saved === 'light' || saved === 'daylight' || saved === 'paper') {
      document.documentElement.setAttribute('data-theme', 'light');
    } else {
      document.documentElement.setAttribute('data-theme', 'dark');
    }
  } catch (e) {}
})();
