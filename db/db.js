const { Pool } = require('pg');
const sqlite3 = require('sqlite3');
const path = require('path');
const fs = require('fs');

const isPg = !!process.env.DATABASE_URL;
let pgPool = null;
let sqliteDb = null;

if (isPg) {
  console.log('Database Mode: PostgreSQL (Supabase)');
  pgPool = new Pool({
    connectionString: process.env.DATABASE_URL,
    ssl: { rejectUnauthorized: false } // Required for Supabase in many deployments
  });
} else {
  console.log('Database Mode: SQLite (Local Fallback)');
  const dbPath = path.join(__dirname, '..', '..', 'database.sqlite');
  sqliteDb = new sqlite3.Database(dbPath);
}

// Helper to translate Postgres $1, $2... placeholders to SQLite ? placeholders
function translateQuery(text) {
  if (isPg) return text;
  return text.replace(/\$\d+/g, '?');
}

/**
 * Unified query method
 */
function query(text, params = []) {
  const sql = translateQuery(text);

  if (isPg) {
    return pgPool.query(sql, params).then(res => res.rows);
  } else {
    return new Promise((resolve, reject) => {
      // Differentiate between write (run) and read (all) queries for SQLite
      const isWrite = /^\s*(insert|update|delete|create|drop|alter|begin|commit|rollback)/i.test(sql);

      if (isWrite) {
        sqliteDb.run(sql, params, function (err) {
          if (err) return reject(err);
          // Return rows structure or similar for compatibility
          resolve({ lastID: this.lastID, changes: this.changes });
        });
      } else {
        sqliteDb.all(sql, params, (err, rows) => {
          if (err) return reject(err);
          resolve(rows);
        });
      }
    });
  }
}

/**
 * Run operations in a transaction
 */
async function transaction(callback) {
  if (isPg) {
    const client = await pgPool.connect();
    try {
      await client.query('BEGIN');
      const execute = (text, params = []) => client.query(text, params).then(res => res.rows);
      const result = await callback(execute);
      await client.query('COMMIT');
      return result;
    } catch (e) {
      await client.query('ROLLBACK');
      throw e;
    } finally {
      client.release();
    }
  } else {
    return new Promise((resolve, reject) => {
      sqliteDb.serialize(async () => {
        sqliteDb.run('BEGIN TRANSACTION', async (err) => {
          if (err) return reject(err);

          const execute = (text, params = []) => {
            const sql = translateQuery(text);
            return new Promise((res, rej) => {
              const isWrite = /^\s*(insert|update|delete|create|drop|alter)/i.test(sql);
              if (isWrite) {
                sqliteDb.run(sql, params, function (e) {
                  if (e) return rej(e);
                  res({ lastID: this.lastID, changes: this.changes });
                });
              } else {
                sqliteDb.all(sql, params, (e, rows) => {
                  if (e) return rej(e);
                  res(rows);
                });
              }
            });
          };

          try {
            const result = await callback(execute);
            sqliteDb.run('COMMIT', (commitErr) => {
              if (commitErr) return reject(commitErr);
              resolve(result);
            });
          } catch (callbackErr) {
            sqliteDb.run('ROLLBACK', () => {
              reject(callbackErr);
            });
          }
        });
      });
    });
  }
}

// Schemas
const pgSchema = `
CREATE TABLE IF NOT EXISTS users (
  id SERIAL PRIMARY KEY,
  name VARCHAR(255),
  email VARCHAR(255) UNIQUE NOT NULL,
  password_hash VARCHAR(255) NOT NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS companies (
  id SERIAL PRIMARY KEY,
  user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
  name VARCHAR(255) NOT NULL,
  gstin VARCHAR(15),
  state VARCHAR(100) NOT NULL,
  financial_year_start DATE NOT NULL
);

CREATE TABLE IF NOT EXISTS ledgers (
  id SERIAL PRIMARY KEY,
  company_id INTEGER REFERENCES companies(id) ON DELETE CASCADE,
  name VARCHAR(255) NOT NULL,
  type VARCHAR(50) NOT NULL, -- 'Customer', 'Supplier'
  group_id VARCHAR(50),
  opening_balance DECIMAL(15, 2) DEFAULT 0.00,
  gstin VARCHAR(15),
  state VARCHAR(100),
  mobile VARCHAR(20),
  address VARCHAR(500)
);

CREATE TABLE IF NOT EXISTS stock_items (
  id SERIAL PRIMARY KEY,
  company_id INTEGER REFERENCES companies(id) ON DELETE CASCADE,
  name VARCHAR(255) NOT NULL,
  sku VARCHAR(100),
  purchase_price DECIMAL(15, 2) DEFAULT 0.00,
  selling_price DECIMAL(15, 2) DEFAULT 0.00,
  quantity DECIMAL(15, 2) DEFAULT 0.00,
  gst_percent DECIMAL(5, 2) DEFAULT 0.00,
  unit VARCHAR(50) DEFAULT 'PCS',
  stock_group VARCHAR(100)
);

CREATE TABLE IF NOT EXISTS vouchers (
  id SERIAL PRIMARY KEY,
  company_id INTEGER REFERENCES companies(id) ON DELETE CASCADE,
  type VARCHAR(50) NOT NULL, -- 'SALES', 'PURCHASE'
  voucher_no VARCHAR(100) NOT NULL,
  date DATE NOT NULL,
  party_ledger_id INTEGER REFERENCES ledgers(id) ON DELETE RESTRICT,
  total DECIMAL(15, 2) DEFAULT 0.00,
  gst_total DECIMAL(15, 2) DEFAULT 0.00,
  net_amount DECIMAL(15, 2) DEFAULT 0.00,
  UNIQUE(company_id, type, voucher_no)
);

CREATE TABLE IF NOT EXISTS voucher_items (
  id SERIAL PRIMARY KEY,
  voucher_id INTEGER REFERENCES vouchers(id) ON DELETE CASCADE,
  stock_item_id INTEGER REFERENCES stock_items(id) ON DELETE RESTRICT,
  qty DECIMAL(15, 2) NOT NULL,
  rate DECIMAL(15, 2) NOT NULL,
  gst_percent DECIMAL(5, 2) NOT NULL,
  amount DECIMAL(15, 2) NOT NULL
);

CREATE TABLE IF NOT EXISTS simple_vouchers (
  id SERIAL PRIMARY KEY,
  company_id INTEGER REFERENCES companies(id) ON DELETE CASCADE,
  type VARCHAR(50) NOT NULL, -- 'CONTRA', 'PAYMENT', 'RECEIPT', 'JOURNAL', 'CREDIT_NOTE', 'DEBIT_NOTE'
  voucher_no VARCHAR(100) NOT NULL,
  date DATE NOT NULL,
  debit_ledger_id INTEGER REFERENCES ledgers(id) ON DELETE RESTRICT,
  credit_ledger_id INTEGER REFERENCES ledgers(id) ON DELETE RESTRICT,
  amount DECIMAL(15, 2) NOT NULL,
  narration VARCHAR(500),
  UNIQUE(company_id, type, voucher_no)
);
`;

const sqliteSchema = `
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT,
  email TEXT UNIQUE NOT NULL,
  password_hash TEXT NOT NULL,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS companies (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  gstin TEXT,
  state TEXT NOT NULL,
  financial_year_start TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS ledgers (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  company_id INTEGER REFERENCES companies(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  type TEXT NOT NULL,
  group_id TEXT,
  opening_balance DECIMAL(15, 2) DEFAULT 0.00,
  gstin TEXT,
  state TEXT,
  mobile TEXT,
  address TEXT
);

CREATE TABLE IF NOT EXISTS stock_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  company_id INTEGER REFERENCES companies(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  sku TEXT,
  purchase_price DECIMAL(15, 2) DEFAULT 0.00,
  selling_price DECIMAL(15, 2) DEFAULT 0.00,
  quantity DECIMAL(15, 2) DEFAULT 0.00,
  gst_percent DECIMAL(5, 2) DEFAULT 0.00,
  unit TEXT DEFAULT 'PCS',
  stock_group TEXT
);

CREATE TABLE IF NOT EXISTS vouchers (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  company_id INTEGER REFERENCES companies(id) ON DELETE CASCADE,
  type TEXT NOT NULL,
  voucher_no TEXT NOT NULL,
  date TEXT NOT NULL,
  party_ledger_id INTEGER REFERENCES ledgers(id) ON DELETE RESTRICT,
  total DECIMAL(15, 2) DEFAULT 0.00,
  gst_total DECIMAL(15, 2) DEFAULT 0.00,
  net_amount DECIMAL(15, 2) DEFAULT 0.00,
  UNIQUE(company_id, type, voucher_no)
);

CREATE TABLE IF NOT EXISTS voucher_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  voucher_id INTEGER REFERENCES vouchers(id) ON DELETE CASCADE,
  stock_item_id INTEGER REFERENCES stock_items(id) ON DELETE RESTRICT,
  qty DECIMAL(15, 2) NOT NULL,
  rate DECIMAL(15, 2) NOT NULL,
  gst_percent DECIMAL(5, 2) NOT NULL,
  amount DECIMAL(15, 2) NOT NULL
);

CREATE TABLE IF NOT EXISTS simple_vouchers (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  company_id INTEGER REFERENCES companies(id) ON DELETE CASCADE,
  type TEXT NOT NULL,
  voucher_no TEXT NOT NULL,
  date TEXT NOT NULL,
  debit_ledger_id INTEGER REFERENCES ledgers(id) ON DELETE RESTRICT,
  credit_ledger_id INTEGER REFERENCES ledgers(id) ON DELETE RESTRICT,
  amount DECIMAL(15, 2) NOT NULL,
  narration TEXT,
  UNIQUE(company_id, type, voucher_no)
);
`;

/**
 * Initialize DB tables
 */
async function initDb() {
  const schema = isPg ? pgSchema : sqliteSchema;

  if (isPg) {
    try {
      await pgPool.query(schema);
      // Migration: add stock_group column if it doesn't exist on an older DB
      await pgPool.query(`ALTER TABLE stock_items ADD COLUMN IF NOT EXISTS stock_group VARCHAR(100);`);
      // Migration: add mobile/address columns to ledgers if they don't exist on an older DB
      await pgPool.query(`ALTER TABLE ledgers ADD COLUMN IF NOT EXISTS mobile VARCHAR(20);`);
      await pgPool.query(`ALTER TABLE ledgers ADD COLUMN IF NOT EXISTS address VARCHAR(500);`);
      // Migration: add name column to users if it doesn't exist on an older DB
      await pgPool.query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS name VARCHAR(255);`);
      console.log('PostgreSQL database schemas verified/initialized.');
    } catch (err) {
      console.error('Failed to initialize PostgreSQL database:', err.message);
      throw err;
    }
  } else {
    return new Promise((resolve, reject) => {
      sqliteDb.exec(schema, (err) => {
        if (err) {
          console.error('Failed to initialize SQLite database:', err.message);
          return reject(err);
        }
        // Migration: add stock_group column if it doesn't exist on an older local DB
        sqliteDb.all(`PRAGMA table_info(stock_items);`, [], (pErr, columns) => {
          if (pErr) {
            console.error('Failed to read stock_items schema:', pErr.message);
            return reject(pErr);
          }
          const hasStockGroup = columns.some(c => c.name === 'stock_group');

          const runStockGroupMigration = () => new Promise((res, rej) => {
            if (hasStockGroup) return res();
            sqliteDb.run(`ALTER TABLE stock_items ADD COLUMN stock_group TEXT;`, (aErr) => {
              if (aErr) return rej(aErr);
              res();
            });
          });

          // Migration: add mobile/address columns to ledgers if they don't exist
          const runLedgerMigration = () => new Promise((res, rej) => {
            sqliteDb.all(`PRAGMA table_info(ledgers);`, [], (lErr, ledgerColumns) => {
              if (lErr) return rej(lErr);
              const hasMobile = ledgerColumns.some(c => c.name === 'mobile');
              const hasAddress = ledgerColumns.some(c => c.name === 'address');
              const tasks = [];
              if (!hasMobile) tasks.push(new Promise((r2, j2) => sqliteDb.run(`ALTER TABLE ledgers ADD COLUMN mobile TEXT;`, (e) => e ? j2(e) : r2())));
              if (!hasAddress) tasks.push(new Promise((r2, j2) => sqliteDb.run(`ALTER TABLE ledgers ADD COLUMN address TEXT;`, (e) => e ? j2(e) : r2())));
              Promise.all(tasks).then(res).catch(rej);
            });
          });

          // Migration: add name column to users if it doesn't exist
          const runUsersMigration = () => new Promise((res, rej) => {
            sqliteDb.all(`PRAGMA table_info(users);`, [], (uErr, userColumns) => {
              if (uErr) return rej(uErr);
              const hasName = userColumns.some(c => c.name === 'name');
              if (hasName) return res();
              sqliteDb.run(`ALTER TABLE users ADD COLUMN name TEXT;`, (e) => e ? rej(e) : res());
            });
          });

          runStockGroupMigration()
            .then(runLedgerMigration)
            .then(runUsersMigration)
            .then(() => {
              console.log('SQLite database schemas verified/initialized (migrations applied).');
              resolve();
            })
            .catch((mErr) => {
              console.error('Failed to migrate SQLite tables:', mErr.message);
              reject(mErr);
            });
        });
      });
    });
  }
}

module.exports = {
  query,
  transaction,
  initDb,
  isPg
};