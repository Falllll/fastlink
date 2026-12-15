import { loadConfig, loadDotEnv } from '../config.js';
import { openDatabase } from './client.js';

loadDotEnv();
const config = loadConfig();
const database = await openDatabase(config);
await database.migrate();
await database.close();
console.log(`Migrations applied (${database.kind}).`);
