const {test, before}=require('node:test');
const assert=require('node:assert/strict');
let formatDateLabel;
before(async () => {
  ({ formatDateLabel } = await import('../src/frontend/src/workspace/date-label.js'));
});
function label(now,stamp,zone='Asia/Shanghai'){
  const previous = process.env.TZ;
  try {
    process.env.TZ = zone;
    return formatDateLabel(stamp, text => text, new Date(now));
  } finally {
    if (previous === undefined) delete process.env.TZ;
    else process.env.TZ = previous;
  }
}
test('yesterday evening is yesterday even when less than 24 hours ago',()=>{
 assert.equal(label('2026-11-15T10:00:00+08:00','2026-11-14T21:11:00+08:00'),'昨天 21:11');
});
test('local calendar dates handle UTC timestamps and month/year boundaries',()=>{
 assert.equal(label('2026-11-15T00:05:00+08:00','2026-11-14T16:01:00Z'),'今天 00:01');
 assert.equal(label('2026-03-01T00:05:00+08:00','2026-02-28T23:59:00+08:00'),'昨天 23:59');
 assert.equal(label('2027-01-01T00:05:00+08:00','2026-12-31T23:59:00+08:00'),'昨天 23:59');
});
test('calendar day counting survives short and long daylight saving days',()=>{
 assert.equal(label('2026-03-09T00:10:00-04:00','2026-03-08T00:20:00-05:00','America/New_York'),'昨天 00:20');
 assert.equal(label('2026-11-01T23:50:00-05:00','2026-11-01T00:10:00-04:00','America/New_York'),'今天 00:10');
});
test('future calendar dates are not called today, invalid input remains empty',()=>{
 assert.equal(label('2026-11-15T10:00:00+08:00','2026-11-16T21:11:00+08:00'),'2026-11-16 21:11');
 assert.equal(label('2026-11-15T10:00:00+08:00','invalid'),'');
 assert.equal(label('2026-11-15T10:00:00+08:00',''),'');
});
