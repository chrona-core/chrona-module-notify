export const settingsConfig = {
  'daily-cap': { type: 'number', scope: 'module', apply: 'reload', default: 5, min: 0, max: 50, description: '每日通知上限' },
  timezone: { type: 'string', scope: 'module', apply: 'reload', default: 'Asia/Shanghai', description: '时区' },
  'digest-at': { type: 'string', scope: 'module', apply: 'reload', default: '09:00', description: '摘要时间' },
  'quiet-start': { type: 'string', scope: 'module', apply: 'reload', default: '23:00', description: '免打扰开始' },
  'quiet-end': { type: 'string', scope: 'module', apply: 'reload', default: '08:00', description: '免打扰结束' },
};
