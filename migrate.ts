import { runMigration, storage } from "chrona/storage";
import { migrateFormat } from "./format-migration";

await runMigration(1, 2, () => migrateFormat(storage.resource("notifications", "sqlite")()));
