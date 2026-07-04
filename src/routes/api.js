const express = require('express');
const router = express.Router();
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const db = require('../db/db');
const { authenticateToken, JWT_SECRET } = require('../middleware/auth');

// ==========================================
// 1. AUTHENTICATION ENDPOINTS
// ==========================================

// Register
router.post('/auth/register', async (req, res) => {
  const { name, email, password } = req.body;
  if (!name || !email || !password) {
    return res.status(400).json({ error: 'Name, email and password are required' });
  }

  try {
    const existing = await db.query('SELECT * FROM users WHERE email = $1', [email]);
    if (existing.length > 0) {
      return res.status(400).json({ error: 'Email already registered' });
    }

    const hash = await bcrypt.hash(password, 10);
    const result = await db.query(
      'INSERT INTO users (name, email, password_hash) VALUES ($1, $2, $3) RETURNING id, name, email',
      [name, email, hash]
    );

    // If SQLite, returning doesn't work, so query again
    let user = result[0];
    if (!db.isPg) {
      const sqliteUser = await db.query('SELECT id, name, email FROM users WHERE email = $1', [email]);
      user = sqliteUser[0];
    }

    res.status(201).json({ message: 'Your account is created, now sign in', user });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Login
router.post('/auth/login', async (req, res) => {
  const { email, password } = req.body;
  if (!email || !password) {
    return res.status(400).json({ error: 'Email and password are required' });
  }

  try {
    const users = await db.query('SELECT * FROM users WHERE email = $1', [email]);
    if (users.length === 0) {
      return res.status(400).json({ error: 'Invalid email or password' });
    }

    const user = users[0];
    const match = await bcrypt.compare(password, user.password_hash);
    if (!match) {
      return res.status(400).json({ error: 'Invalid email or password' });
    }

    const token = jwt.sign({ id: user.id, name: user.name, email: user.email }, JWT_SECRET, {
      expiresIn: '24h'
    });

    res.cookie('token', token, {
      httpOnly: true,
      secure: process.env.NODE_ENV === 'production',
      sameSite: 'lax',
      maxAge: 24 * 60 * 60 * 1000 // 24 hours
    });

    res.json({ message: 'Logged in successfully', user: { id: user.id, name: user.name, email: user.email } });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Logout
router.post('/auth/logout', (req, res) => {
  res.clearCookie('token');
  res.json({ message: 'Logged out successfully' });
});

// Get Current User (Me)
router.get('/auth/me', authenticateToken, (req, res) => {
  res.json({ user: req.user });
});


// ==========================================
// 2. COMPANY ENDPOINTS (Max 5 per user)
// ==========================================

router.get('/companies', authenticateToken, async (req, res) => {
  try {
    const companies = await db.query('SELECT * FROM companies WHERE user_id = $1', [req.user.id]);
    res.json(companies);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.post('/companies', authenticateToken, async (req, res) => {
  const { name, gstin, state, financial_year_start } = req.body;
  if (!name || !state || !financial_year_start) {
    return res.status(400).json({ error: 'Name, state, and financial year are required' });
  }

  try {
    const existing = await db.query('SELECT COUNT(*) as count FROM companies WHERE user_id = $1', [req.user.id]);
    const count = parseInt(existing[0].count || existing[0].COUNT || 0, 10);
    if (count >= 5) {
      return res.status(400).json({ error: 'Limit of 5 companies reached' });
    }

    const result = await db.query(
      'INSERT INTO companies (user_id, name, gstin, state, financial_year_start) VALUES ($1, $2, $3, $4, $5) RETURNING *',
      [req.user.id, name, gstin, state, financial_year_start]
    );

    let company = result[0];
    if (!db.isPg) {
      const sqliteCo = await db.query('SELECT * FROM companies WHERE user_id = $1 ORDER BY id DESC LIMIT 1', [req.user.id]);
      company = sqliteCo[0];
    }

    res.status(201).json(company);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.put('/companies/:id', authenticateToken, async (req, res) => {
  const { name, gstin, state, financial_year_start } = req.body;
  const { id } = req.params;
  try {
    const check = await db.query('SELECT * FROM companies WHERE id = $1 AND user_id = $2', [id, req.user.id]);
    if (check.length === 0) return res.status(404).json({ error: 'Company not found' });

    await db.query(
      'UPDATE companies SET name = $1, gstin = $2, state = $3, financial_year_start = $4 WHERE id = $5',
      [name || check[0].name, gstin, state || check[0].state, financial_year_start || check[0].financial_year_start, id]
    );

    res.json({ message: 'Company updated successfully' });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.delete('/companies/:id', authenticateToken, async (req, res) => {
  const { id } = req.params;
  try {
    const check = await db.query('SELECT * FROM companies WHERE id = $1 AND user_id = $2', [id, req.user.id]);
    if (check.length === 0) return res.status(404).json({ error: 'Company not found' });

    await db.query('DELETE FROM companies WHERE id = $1', [id]);
    res.json({ message: 'Company deleted successfully' });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});


// ==========================================
// 3. LEDGER MASTER ENDPOINTS
// ==========================================

const getCompanyId = (req, res, next) => {
  const companyId = req.headers['x-company-id'];
  if (!companyId) {
    return res.status(400).json({ error: 'x-company-id header is missing' });
  }
  req.companyId = companyId;
  next();
};

router.get('/ledgers', authenticateToken, getCompanyId, async (req, res) => {
  const { search, type } = req.query;
  let sql = 'SELECT * FROM ledgers WHERE company_id = $1';
  const params = [req.companyId];

  if (type) {
    params.push(type);
    sql += ` AND type = $${params.length}`;
  }

  if (search) {
    params.push(`%${search}%`);
    sql += ` AND name LIKE $${params.length}`;
  }

  sql += ' ORDER BY name ASC';

  try {
    const ledgers = await db.query(sql, params);
    res.json(ledgers);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.post('/ledgers', authenticateToken, getCompanyId, async (req, res) => {
  const { name, type, group_id, opening_balance, gstin, state, mobile, address } = req.body;
  if (!name || !type) {
    return res.status(400).json({ error: 'Name and Type are required' });
  }

  try {
    const result = await db.query(
      'INSERT INTO ledgers (company_id, name, type, group_id, opening_balance, gstin, state, mobile, address) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING *',
      [req.companyId, name, type, group_id, opening_balance || 0, gstin, state, mobile || null, address || null]
    );

    let ledger = result[0];
    if (!db.isPg) {
      const sqliteLedger = await db.query('SELECT * FROM ledgers WHERE company_id = $1 ORDER BY id DESC LIMIT 1', [req.companyId]);
      ledger = sqliteLedger[0];
    }
    res.status(201).json(ledger);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.put('/ledgers/:id', authenticateToken, getCompanyId, async (req, res) => {
  const { name, type, group_id, opening_balance, gstin, state, mobile, address } = req.body;
  const { id } = req.params;

  try {
    const check = await db.query('SELECT * FROM ledgers WHERE id = $1 AND company_id = $2', [id, req.companyId]);
    if (check.length === 0) return res.status(404).json({ error: 'Ledger not found' });

    await db.query(
      'UPDATE ledgers SET name = $1, type = $2, group_id = $3, opening_balance = $4, gstin = $5, state = $6, mobile = $7, address = $8 WHERE id = $9',
      [name || check[0].name, type || check[0].type, group_id, opening_balance || 0, gstin, state, mobile || null, address || null, id]
    );

    res.json({ message: 'Ledger updated successfully' });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.delete('/ledgers/:id', authenticateToken, getCompanyId, async (req, res) => {
  const { id } = req.params;
  try {
    const check = await db.query('SELECT * FROM ledgers WHERE id = $1 AND company_id = $2', [id, req.companyId]);
    if (check.length === 0) return res.status(404).json({ error: 'Ledger not found' });

    // Check if ledger is referenced in vouchers
    const voucherRefs = await db.query('SELECT id FROM vouchers WHERE party_ledger_id = $1 LIMIT 1', [id]);
    if (voucherRefs.length > 0) {
      return res.status(400).json({ error: 'Cannot delete ledger as it is used in accounting vouchers.' });
    }

    await db.query('DELETE FROM ledgers WHERE id = $1', [id]);
    res.json({ message: 'Ledger deleted successfully' });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});


// ==========================================
// 4. STOCK ITEM ENDPOINTS
// ==========================================

router.get('/stock-items', authenticateToken, getCompanyId, async (req, res) => {
  const { search } = req.query;
  let sql = 'SELECT * FROM stock_items WHERE company_id = $1';
  const params = [req.companyId];

  if (search) {
    params.push(`%${search}%`);
    sql += ` AND name LIKE $${params.length}`;
  }

  sql += ' ORDER BY name ASC';

  try {
    const items = await db.query(sql, params);
    res.json(items);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.post('/stock-items', authenticateToken, getCompanyId, async (req, res) => {
  const { name, sku, purchase_price, selling_price, quantity, gst_percent, unit, stock_group } = req.body;
  if (!name) return res.status(400).json({ error: 'Item name is required' });

  try {
    const result = await db.query(
      'INSERT INTO stock_items (company_id, name, sku, purchase_price, selling_price, quantity, gst_percent, unit, stock_group) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING *',
      [req.companyId, name, sku, purchase_price || 0, selling_price || 0, quantity || 0, gst_percent || 0, unit || 'PCS', stock_group || null]
    );

    let item = result[0];
    if (!db.isPg) {
      const sqliteItem = await db.query('SELECT * FROM stock_items WHERE company_id = $1 ORDER BY id DESC LIMIT 1', [req.companyId]);
      item = sqliteItem[0];
    }
    res.status(201).json(item);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.put('/stock-items/:id', authenticateToken, getCompanyId, async (req, res) => {
  const { name, sku, purchase_price, selling_price, quantity, gst_percent, unit, stock_group } = req.body;
  const { id } = req.params;

  try {
    const check = await db.query('SELECT * FROM stock_items WHERE id = $1 AND company_id = $2', [id, req.companyId]);
    if (check.length === 0) return res.status(404).json({ error: 'Stock item not found' });

    await db.query(
      'UPDATE stock_items SET name = $1, sku = $2, purchase_price = $3, selling_price = $4, quantity = $5, gst_percent = $6, unit = $7, stock_group = $8 WHERE id = $9',
      [name || check[0].name, sku, purchase_price || 0, selling_price || 0, quantity || 0, gst_percent || 0, unit || 'PCS', stock_group || null, id]
    );

    res.json({ message: 'Stock item updated successfully' });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.delete('/stock-items/:id', authenticateToken, getCompanyId, async (req, res) => {
  const { id } = req.params;
  try {
    const check = await db.query('SELECT * FROM stock_items WHERE id = $1 AND company_id = $2', [id, req.companyId]);
    if (check.length === 0) return res.status(404).json({ error: 'Stock item not found' });

    // Check if referenced in voucher items
    const itemRefs = await db.query('SELECT id FROM voucher_items WHERE stock_item_id = $1 LIMIT 1', [id]);
    if (itemRefs.length > 0) {
      return res.status(400).json({ error: 'Cannot delete item as it is referenced in vouchers.' });
    }

    await db.query('DELETE FROM stock_items WHERE id = $1', [id]);
    res.json({ message: 'Stock item deleted successfully' });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});


// ==========================================
// 5. VOUCHER ENDPOINTS
// ==========================================

// Get Vouchers List
router.get('/vouchers', authenticateToken, getCompanyId, async (req, res) => {
  try {
    const vouchers = await db.query(
      `SELECT v.*, l.name as party_name, l.state as party_state, c.state as company_state
       FROM vouchers v 
       LEFT JOIN ledgers l ON v.party_ledger_id = l.id 
       LEFT JOIN companies c ON v.company_id = c.id
       WHERE v.company_id = $1 
       ORDER BY v.date DESC, v.id DESC`,
      [req.companyId]
    );
    res.json(vouchers);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Create Voucher (Sales or Purchase)
router.post('/vouchers', authenticateToken, getCompanyId, async (req, res) => {
  const { type, date, party_ledger_id, items, invoice_no } = req.body;

  if (!type || !date || !party_ledger_id || !items || !items.length) {
    return res.status(400).json({ error: 'Type, Date, Party Ledger, and Items are required' });
  }

  try {
    // 1. Fetch Company & Party Details to verify and calculate GST
    const company = (await db.query('SELECT * FROM companies WHERE id = $1', [req.companyId]))[0];
    const party = (await db.query('SELECT * FROM ledgers WHERE id = $1 AND company_id = $2', [party_ledger_id, req.companyId]))[0];

    if (!company) return res.status(404).json({ error: 'Company not found' });
    if (!party) return res.status(404).json({ error: 'Party Ledger not found' });

    // 2. Run everything in a single transaction
    const finalVoucher = await db.transaction(async (execute) => {
      // Calculate amounts
      let totalAmountBeforeTax = 0;
      let totalGstAmount = 0;

      const enrichedItems = [];

      for (const item of items) {
        const stockItems = await execute('SELECT * FROM stock_items WHERE id = $1 AND company_id = $2', [item.stock_item_id, req.companyId]);
        const dbItem = stockItems[0];
        if (!dbItem) throw new Error(`Stock Item ID ${item.stock_item_id} not found`);

        const qty = parseFloat(item.qty);
        const rate = parseFloat(item.rate || (type === 'SALES' ? dbItem.selling_price : dbItem.purchase_price));
        const gst_percent = parseFloat(dbItem.gst_percent);
        const amount = qty * rate;
        const itemGst = amount * (gst_percent / 100);

        totalAmountBeforeTax += amount;
        totalGstAmount += itemGst;

        enrichedItems.push({
          stock_item_id: dbItem.id,
          qty,
          rate,
          gst_percent,
          amount,
          current_qty: parseFloat(dbItem.quantity)
        });
      }

      const netAmount = totalAmountBeforeTax + totalGstAmount;

      // 3. Generate or Verify Voucher Number
      let finalVoucherNo = invoice_no;
      if (type === 'SALES') {
        const dateObj = new Date(date);
        const year = dateObj.getFullYear();
        const prefix = `INV-${year}-`;

        const latestVouchers = await execute(
          'SELECT voucher_no FROM vouchers WHERE company_id = $1 AND type = $2 AND voucher_no LIKE $3 ORDER BY voucher_no DESC LIMIT 1',
          [req.companyId, 'SALES', `${prefix}%`]
        );

        let nextNum = 1;
        if (latestVouchers.length > 0) {
          const match = latestVouchers[0].voucher_no.match(/(\d+)$/);
          if (match) {
            nextNum = parseInt(match[0], 10) + 1;
          }
        }
        finalVoucherNo = `${prefix}${String(nextNum).padStart(4, '0')}`;
      } else {
        // PURCHASE: generate default if not provided
        if (!finalVoucherNo) {
          const dateObj = new Date(date);
          const year = dateObj.getFullYear();
          const prefix = `PUR-${year}-`;

          const latestVouchers = await execute(
            'SELECT voucher_no FROM vouchers WHERE company_id = $1 AND type = $2 AND voucher_no LIKE $3 ORDER BY voucher_no DESC LIMIT 1',
            [req.companyId, 'PURCHASE', `${prefix}%`]
          );

          let nextNum = 1;
          if (latestVouchers.length > 0) {
            const match = latestVouchers[0].voucher_no.match(/(\d+)$/);
            if (match) {
              nextNum = parseInt(match[0], 10) + 1;
            }
          }
          finalVoucherNo = `${prefix}${String(nextNum).padStart(4, '0')}`;
        }
      }

      // Check duplicates
      const dup = await execute('SELECT id FROM vouchers WHERE company_id = $1 AND type = $2 AND voucher_no = $3', [
        req.companyId,
        type,
        finalVoucherNo
      ]);
      if (dup.length > 0) {
        throw new Error(`Voucher number ${finalVoucherNo} already exists for this company`);
      }

      // 4. Insert Voucher record
      const vResult = await execute(
        `INSERT INTO vouchers (company_id, type, voucher_no, date, party_ledger_id, total, gst_total, net_amount) 
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING *`,
        [req.companyId, type, finalVoucherNo, date, party_ledger_id, totalAmountBeforeTax, totalGstAmount, netAmount]
      );

      let voucherId = null;
      if (db.isPg) {
        voucherId = vResult[0].id;
      } else {
        voucherId = vResult.lastID;
      }

      // 5. Insert Voucher Items & Update Stock Levels
      for (const item of enrichedItems) {
        await execute(
          `INSERT INTO voucher_items (voucher_id, stock_item_id, qty, rate, gst_percent, amount) 
           VALUES ($1, $2, $3, $4, $5, $6)`,
          [voucherId, item.stock_item_id, item.qty, item.rate, item.gst_percent, item.amount]
        );

        // Adjust Stock Qty
        // SALES -> decreases stock
        // PURCHASE -> increases stock
        const qtyDiff = type === 'SALES' ? -item.qty : item.qty;
        const newQty = item.current_qty + qtyDiff;

        await execute(
          'UPDATE stock_items SET quantity = $1 WHERE id = $2',
          [newQty, item.stock_item_id]
        );
      }

      return { id: voucherId, voucher_no: finalVoucherNo, total: totalAmountBeforeTax, gst_total: totalGstAmount, net_amount: netAmount };
    });

    res.status(201).json({ message: 'Voucher saved successfully', voucher: finalVoucher });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Delete Voucher (and restore stock levels!)
router.delete('/vouchers/:id', authenticateToken, getCompanyId, async (req, res) => {
  const { id } = req.params;
  try {
    const vouchers = await db.query('SELECT * FROM vouchers WHERE id = $1 AND company_id = $2', [id, req.companyId]);
    const voucher = vouchers[0];
    if (!voucher) return res.status(404).json({ error: 'Voucher not found' });

    // Restore stock and delete in transaction
    await db.transaction(async (execute) => {
      const vItems = await execute('SELECT * FROM voucher_items WHERE voucher_id = $1', [id]);

      for (const item of vItems) {
        const stockItems = await execute('SELECT quantity FROM stock_items WHERE id = $1', [item.stock_item_id]);
        if (stockItems.length > 0) {
          // If voucher was SALES, stock was decreased, so we ADD back.
          // If voucher was PURCHASE, stock was increased, so we SUBTRACT.
          const currentQty = parseFloat(stockItems[0].quantity || 0);
          const restoreQty = voucher.type === 'SALES' ? parseFloat(item.qty) : -parseFloat(item.qty);
          await execute('UPDATE stock_items SET quantity = $1 WHERE id = $2', [currentQty + restoreQty, item.stock_item_id]);
        }
      }

      await execute('DELETE FROM vouchers WHERE id = $1', [id]);
    });

    res.json({ message: 'Voucher deleted and stock levels restored successfully' });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});


// ==========================================
// 6. SIMPLE VOUCHER ENDPOINTS
// (Contra, Payment, Receipt, Journal, Credit Note, Debit Note)
// ==========================================
const SIMPLE_VOUCHER_TYPES = ['CONTRA', 'PAYMENT', 'RECEIPT', 'JOURNAL', 'CREDIT_NOTE', 'DEBIT_NOTE'];
const SIMPLE_VOUCHER_PREFIX = {
  CONTRA: 'CTR',
  PAYMENT: 'PYT',
  RECEIPT: 'RCT',
  JOURNAL: 'JRN',
  CREDIT_NOTE: 'CRN',
  DEBIT_NOTE: 'DBN'
};

// Get Simple Vouchers List (optionally filter by type)
router.get('/simple-vouchers', authenticateToken, getCompanyId, async (req, res) => {
  const { type } = req.query;
  let sql = `
    SELECT sv.*, 
      d.name AS debit_ledger_name, 
      c.name AS credit_ledger_name 
    FROM simple_vouchers sv
    LEFT JOIN ledgers d ON sv.debit_ledger_id = d.id
    LEFT JOIN ledgers c ON sv.credit_ledger_id = c.id
    WHERE sv.company_id = $1
  `;
  const params = [req.companyId];

  if (type) {
    params.push(type);
    sql += ` AND sv.type = $${params.length}`;
  }

  sql += ' ORDER BY sv.date DESC, sv.id DESC';

  try {
    const rows = await db.query(sql, params);
    res.json(rows);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Create Simple Voucher
router.post('/simple-vouchers', authenticateToken, getCompanyId, async (req, res) => {
  const { type, date, debit_ledger_id, credit_ledger_id, amount, narration } = req.body;

  if (!type || !SIMPLE_VOUCHER_TYPES.includes(type)) {
    return res.status(400).json({ error: `Type must be one of ${SIMPLE_VOUCHER_TYPES.join(', ')}` });
  }
  if (!date || !debit_ledger_id || !credit_ledger_id || !amount) {
    return res.status(400).json({ error: 'Date, Debit Ledger, Credit Ledger, and Amount are required' });
  }
  if (String(debit_ledger_id) === String(credit_ledger_id)) {
    return res.status(400).json({ error: 'Debit and Credit ledgers must be different' });
  }

  try {
    const debitLedger = (await db.query('SELECT * FROM ledgers WHERE id = $1 AND company_id = $2', [debit_ledger_id, req.companyId]))[0];
    const creditLedger = (await db.query('SELECT * FROM ledgers WHERE id = $1 AND company_id = $2', [credit_ledger_id, req.companyId]))[0];
    if (!debitLedger) return res.status(404).json({ error: 'Debit ledger not found' });
    if (!creditLedger) return res.status(404).json({ error: 'Credit ledger not found' });

    // Auto-generate voucher number e.g. PYT-2026-0001
    const dateObj = new Date(date);
    const year = dateObj.getFullYear();
    const prefix = `${SIMPLE_VOUCHER_PREFIX[type]}-${year}-`;

    const latest = await db.query(
      'SELECT voucher_no FROM simple_vouchers WHERE company_id = $1 AND type = $2 AND voucher_no LIKE $3 ORDER BY voucher_no DESC LIMIT 1',
      [req.companyId, type, `${prefix}%`]
    );

    let nextNum = 1;
    if (latest.length > 0) {
      const lastNum = parseInt(latest[0].voucher_no.split('-').pop(), 10);
      if (!isNaN(lastNum)) nextNum = lastNum + 1;
    }
    const voucherNo = `${prefix}${String(nextNum).padStart(4, '0')}`;

    const result = await db.query(
      'INSERT INTO simple_vouchers (company_id, type, voucher_no, date, debit_ledger_id, credit_ledger_id, amount, narration) VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING *',
      [req.companyId, type, voucherNo, date, debit_ledger_id, credit_ledger_id, amount, narration || '']
    );

    let voucher = result[0];
    if (!db.isPg) {
      const sqliteV = await db.query('SELECT * FROM simple_vouchers WHERE company_id = $1 ORDER BY id DESC LIMIT 1', [req.companyId]);
      voucher = sqliteV[0];
    }
    res.status(201).json(voucher);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Delete Simple Voucher
router.delete('/simple-vouchers/:id', authenticateToken, getCompanyId, async (req, res) => {
  const { id } = req.params;
  try {
    const check = await db.query('SELECT * FROM simple_vouchers WHERE id = $1 AND company_id = $2', [id, req.companyId]);
    if (check.length === 0) return res.status(404).json({ error: 'Voucher not found' });

    await db.query('DELETE FROM simple_vouchers WHERE id = $1', [id]);
    res.json({ message: 'Voucher deleted successfully' });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ==========================================
// 7. GROUPS, STOCK GROUPS & UNITS (static reference lists)
// ==========================================

router.get('/groups', authenticateToken, (req, res) => {
  res.json(['Assets', 'Liabilities', 'Income', 'Expenses']);
});

router.get('/stock-groups', authenticateToken, (req, res) => {
  res.json(['Electronics', 'Furniture', 'Groceries', 'Medical']);
});

router.get('/units', authenticateToken, (req, res) => {
  res.json(['PCS', 'KG', 'BOX', 'LTR']);
});

// ==========================================
// 8. REPORTS MODULE
// ==========================================

// Trial Balance Report (simplified: opening balance + voucher movements)
router.get('/reports/trial-balance', authenticateToken, getCompanyId, async (req, res) => {
  try {
    const ledgers = await db.query('SELECT * FROM ledgers WHERE company_id = $1 ORDER BY name ASC', [req.companyId]);
    const mainVouchers = await db.query('SELECT * FROM vouchers WHERE company_id = $1', [req.companyId]);
    const simpleVouchers = await db.query('SELECT * FROM simple_vouchers WHERE company_id = $1', [req.companyId]);

    const rows = ledgers.map((ledger) => {
      let debitMovement = 0;
      let creditMovement = 0;

      // Sales increases what the customer owes us (debit); Purchase increases what we owe supplier (credit)
      mainVouchers.forEach((v) => {
        if (String(v.party_ledger_id) === String(ledger.id)) {
          if (v.type === 'SALES') debitMovement += Number(v.net_amount);
          if (v.type === 'PURCHASE') creditMovement += Number(v.net_amount);
        }
      });

      // Simple vouchers: debit_ledger_id is debited, credit_ledger_id is credited
      simpleVouchers.forEach((v) => {
        if (String(v.debit_ledger_id) === String(ledger.id)) debitMovement += Number(v.amount);
        if (String(v.credit_ledger_id) === String(ledger.id)) creditMovement += Number(v.amount);
      });

      const netBalance = Number(ledger.opening_balance) + debitMovement - creditMovement;

      return {
        ledger_id: ledger.id,
        name: ledger.name,
        type: ledger.type,
        group_id: ledger.group_id,
        opening_balance: Number(ledger.opening_balance),
        debit_movement: debitMovement,
        credit_movement: creditMovement,
        debit_balance: netBalance >= 0 ? netBalance : 0,
        credit_balance: netBalance < 0 ? Math.abs(netBalance) : 0
      };
    });

    const totalDebit = rows.reduce((sum, r) => sum + r.debit_balance, 0);
    const totalCredit = rows.reduce((sum, r) => sum + r.credit_balance, 0);

    res.json({ rows, totalDebit, totalCredit });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Stock Summary Report
router.get('/reports/stock-summary', authenticateToken, getCompanyId, async (req, res) => {
  try {
    const items = await db.query('SELECT * FROM stock_items WHERE company_id = $1 ORDER BY name ASC', [req.companyId]);

    const LOW_STOCK_THRESHOLD = 10;

    const rows = items.map((item) => ({
      id: item.id,
      name: item.name,
      sku: item.sku,
      unit: item.unit,
      stock_group: item.stock_group,
      quantity: Number(item.quantity),
      purchase_price: Number(item.purchase_price),
      selling_price: Number(item.selling_price),
      stock_value: Number(item.quantity) * Number(item.purchase_price),
      is_low_stock: Number(item.quantity) < LOW_STOCK_THRESHOLD
    }));

    const totalStockValue = rows.reduce((sum, r) => sum + r.stock_value, 0);
    const lowStockCount = rows.filter((r) => r.is_low_stock).length;

    res.json({ rows, totalStockValue, lowStockCount });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Sales / Purchase Register (simple date-ordered list, reuses vouchers table)
router.get('/reports/register/:type', authenticateToken, getCompanyId, async (req, res) => {
  const { type } = req.params; // 'SALES' or 'PURCHASE'
  if (!['SALES', 'PURCHASE'].includes(type.toUpperCase())) {
    return res.status(400).json({ error: 'Type must be SALES or PURCHASE' });
  }
  try {
    const rows = await db.query(
      `SELECT v.*, l.name as party_name 
       FROM vouchers v 
       LEFT JOIN ledgers l ON v.party_ledger_id = l.id 
       WHERE v.company_id = $1 AND v.type = $2
       ORDER BY v.date DESC, v.id DESC`,
      [req.companyId, type.toUpperCase()]
    );
    const totalAmount = rows.reduce((sum, r) => sum + Number(r.net_amount), 0);
    res.json({ rows, totalAmount });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

module.exports = router;