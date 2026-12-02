import dbInstance from './dbInstance.js'
import { migrateDatabase } from './migrations/index.js'

export function initializeDatabase() {
  return migrateDatabase(dbInstance)
}
