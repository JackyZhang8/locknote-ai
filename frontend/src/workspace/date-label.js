const DAY = 86400000;

export function formatDateLabel(ts, tr, now = new Date()) {
  if (!ts) return '';
  var d = new Date(ts);
  if (Number.isNaN(d.getTime())) return '';
  // Compare local calendar dates, not elapsed 24-hour periods. Mapping each
  // local date to UTC midnight also avoids 23/25-hour daylight-saving days.
  var today = Date.UTC(now.getFullYear(), now.getMonth(), now.getDate());
  var date = Date.UTC(d.getFullYear(), d.getMonth(), d.getDate());
  var days = Math.round((today - date) / DAY);
  var time = pad(d.getHours()) + ':' + pad(d.getMinutes());
  if (days === 0) return tr('今天 ') + time;
  if (days === 1) return tr('昨天') + ' ' + time;
  if (days < 0) return fullDate(ts);
  if (days < 7) return days + tr(' 天前');
  return (d.getMonth() + 1) + tr('月') + d.getDate() + tr('日');
}
function pad(n) { return n < 10 ? '0' + n : '' + n; }
function fullDate(ts) {
  var d = new Date(ts);
  return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) + ' ' + pad(d.getHours()) + ':' + pad(d.getMinutes());
}
