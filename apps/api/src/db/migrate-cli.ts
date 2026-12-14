import { loadConfig, loadDotEnv } from '../config.js';
import { createDatabase } from './client.js';

loadDotEnv();
const config = loadConfig();
const database = createDatabase(config);
await database.migrate();
await database.close();
console.log(`Migrations applied (${database.kind}).`);
