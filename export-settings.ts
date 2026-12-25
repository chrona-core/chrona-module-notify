import { Database } from 'bun:sqlite';
import { validSettings } from './budget';
import { settingsForm } from './settings-form';

using db = new Database(process.argv[2]!, { readonly: true });
const legacy = db.query<{ value: string }, []>("SELECT value FROM kv WHERE key='settings'").get();
if (legacy) {
  const settings = JSON.parse(legacy.value);
  if (!validSettings(settings)) throw new Error('Invalid saved preferences');
  console.log(JSON.stringify({ ...settingsForm(settings), 'daily-cap': settings.dailyCap }, null, 2));
}
