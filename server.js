require('dotenv').config();
const express = require('express');
const cors = require('cors');
const cookieParser = require('cookie-parser');
const db = require('./db/db');
const apiRoutes = require('./routes/api');
const { generateInvoicePDF } = require('./utils/pdf');
const { authenticateToken } = require('./middleware/auth');

const app = express();
const PORT = process.env.PORT || 5001;
// CORS setup
// Next.js frontend runs on port 3000
const allowedOrigins = ['http://localhost:3000', 'http://localhost:3001', 'https://smarterp.vercel.app'];
app.use(cors({
  origin: function (origin, callback) {
    if (!origin || allowedOrigins.indexOf(origin) !== -1) {
      callback(null, true);
    } else {
      callback(new Error('Not allowed by CORS'));
    }
  },
  credentials: true
}));

app.use(express.json());
app.use(cookieParser());

// REST API Router
app.use('/api', apiRoutes);

// PDF Invoice Route
app.get('/api/vouchers/:id/pdf', authenticateToken, async (req, res) => {
  const { id } = req.params;
  const companyId = req.headers['x-company-id'] || req.query.company_id;

  if (!companyId) {
    return res.status(400).json({ error: 'x-company-id header or query param is required' });
  }

  try {
    // 1. Fetch Voucher
    const vouchers = await db.query('SELECT * FROM vouchers WHERE id = $1 AND company_id = $2', [id, companyId]);
    const voucher = vouchers[0];
    if (!voucher) return res.status(404).json({ error: 'Voucher not found' });

    // 2. Fetch Company Details
    const companies = await db.query('SELECT * FROM companies WHERE id = $1', [companyId]);
    const company = companies[0];
    if (!company) return res.status(404).json({ error: 'Company not found' });

    // 3. Fetch Party Ledger Details
    const parties = await db.query('SELECT * FROM ledgers WHERE id = $1 AND company_id = $2', [voucher.party_ledger_id, companyId]);
    const party = parties[0];
    if (!party) return res.status(404).json({ error: 'Party Ledger not found' });

    // 4. Fetch Voucher Line Items (with stock item details like name and sku)
    const items = await db.query(
      `SELECT vi.*, si.name, si.sku 
       FROM voucher_items vi
       LEFT JOIN stock_items si ON vi.stock_item_id = si.id
       WHERE vi.voucher_id = $1`,
      [id]
    );

    // Set headers for PDF download
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename=Invoice-${voucher.voucher_no}.pdf`);

    // Stream PDF directly to client
    generateInvoicePDF(res, voucher, company, party, items);
  } catch (err) {
    console.error('PDF Generation Error:', err);
    res.status(500).json({ error: 'Failed to generate PDF: ' + err.message });
  }
});

// Health check
app.get('/health', (req, res) => {
  res.json({ status: 'ok', database: db.isPg ? 'PostgreSQL' : 'SQLite' });
});

// Start Server and Initialize Database
async function startServer() {
  try {
    await db.initDb();
    app.listen(PORT, () => {
      console.log(`SmartERP backend server running on http://localhost:${PORT}`);
    });
  } catch (err) {
    console.error('Server failed to start due to database error:', err);
    process.exit(1);
  }
}

startServer();
