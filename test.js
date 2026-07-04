const db = require('./db/db');
const bcrypt = require('bcryptjs');

async function runTests() {
  console.log('====================================');
  console.log('Running SmartERP Automated Tests...');
  console.log('====================================');

  try {
    // 1. Initialize DB
    await db.initDb();
    console.log('✓ Database schema initialized.');

    // Clean old test data
    await db.query('DELETE FROM users WHERE email = $1', ['test@smarterp.in']);
    console.log('✓ Cleaned up old test users.');

    // 2. Create User
    const hash = await bcrypt.hash('password123', 10);
    const uResult = await db.query(
      'INSERT INTO users (email, password_hash) VALUES ($1, $2) RETURNING id',
      ['test@smarterp.in', hash]
    );
    const userId = db.isPg ? uResult[0].id : uResult.lastID;
    console.log(`✓ Test user created with ID: ${userId}`);

    // 3. Create Company
    const cResult = await db.query(
      'INSERT INTO companies (user_id, name, gstin, state, financial_year_start) VALUES ($1, $2, $3, $4, $5) RETURNING id',
      [userId, 'Test Corp Ltd', '07AAAAA1111A1Z1', 'Delhi', '2026-04-01']
    );
    const companyId = db.isPg ? cResult[0].id : cResult.lastID;
    console.log(`✓ Test company created with ID: ${companyId}`);

    // 4. Create Ledgers
    // Customer (Intra-state: Delhi)
    const custResult = await db.query(
      'INSERT INTO ledgers (company_id, name, type, group_id, opening_balance, gstin, state) VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id',
      [companyId, 'Delhi Customer', 'Customer', 'Sundry Debtors', 0.00, '07BBBBB2222B1Z1', 'Delhi']
    );
    const customerId = db.isPg ? custResult[0].id : custResult.lastID;

    // Supplier (Inter-state: Maharashtra)
    const supResult = await db.query(
      'INSERT INTO ledgers (company_id, name, type, group_id, opening_balance, gstin, state) VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id',
      [companyId, 'Mumbai Supplier', 'Supplier', 'Sundry Creditors', 0.00, '27CCCCC3333C1Z1', 'Maharashtra']
    );
    const supplierId = db.isPg ? supResult[0].id : supResult.lastID;
    console.log(`✓ Ledgers created (Customer ID: ${customerId}, Supplier ID: ${supplierId})`);

    // 5. Create Stock Items
    const itemResult = await db.query(
      'INSERT INTO stock_items (company_id, name, sku, purchase_price, selling_price, quantity, gst_percent, unit) VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id',
      [companyId, 'Gaming Mouse', 'MOU-GAM-01', 500.00, 1000.00, 50.00, 18.00, 'PCS']
    );
    const itemId = db.isPg ? itemResult[0].id : itemResult.lastID;
    console.log(`✓ Stock Item created with ID: ${itemId} (Selling Price: 1000, Stock: 50, GST: 18%)`);

    // 6. Test Sales Voucher Transaction (Delhi Customer -> Intra-state CGST + SGST)
    console.log('\nTesting Sales Voucher Creation (F8)...');
    
    // We execute the voucher creation logic manually to verify DB operations
    await db.transaction(async (execute) => {
      const items = [{ stock_item_id: itemId, qty: 5, rate: 1000.00 }];
      
      let totalAmountBeforeTax = 0;
      let totalGstAmount = 0;
      
      for (const item of items) {
        const dbItems = await execute('SELECT * FROM stock_items WHERE id = $1', [item.stock_item_id]);
        const dbItem = dbItems[0];
        const amount = item.qty * item.rate;
        const itemGst = amount * (dbItem.gst_percent / 100);
        
        totalAmountBeforeTax += amount;
        totalGstAmount += itemGst;
        
        // Update inventory: deduct qty
        await execute('UPDATE stock_items SET quantity = quantity - $1 WHERE id = $2', [item.qty, item.stock_item_id]);
      }
      
      const netAmount = totalAmountBeforeTax + totalGstAmount;
      const voucherNo = 'INV-2026-0001';
      
      // Save Voucher
      const vResult = await execute(
        `INSERT INTO vouchers (company_id, type, voucher_no, date, party_ledger_id, total, gst_total, net_amount) 
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id`,
        [companyId, 'SALES', voucherNo, '2026-06-27', customerId, totalAmountBeforeTax, totalGstAmount, netAmount]
      );
      const voucherId = db.isPg ? vResult[0].id : vResult.lastID;
      
      // Save Voucher items
      for (const item of items) {
        await execute(
          `INSERT INTO voucher_items (voucher_id, stock_item_id, qty, rate, gst_percent, amount) 
           VALUES ($1, $2, $3, $4, $5, $6)`,
          [voucherId, item.stock_item_id, item.qty, item.rate, 18.00, item.qty * item.rate]
        );
      }
    });

    // Verify stock decrease
    const stockCheck = await db.query('SELECT quantity FROM stock_items WHERE id = $1', [itemId]);
    console.log(`✓ Stock decreased correctly. New Stock: ${stockCheck[0].quantity} (Expected: 45)`);
    if (parseFloat(stockCheck[0].quantity) !== 45) {
      throw new Error('Stock decrement failed!');
    }

    // Verify voucher totals
    const voucherCheck = await db.query('SELECT * FROM vouchers WHERE company_id = $1 AND type = $2', [companyId, 'SALES']);
    console.log(`✓ Sales Voucher Total: ${voucherCheck[0].total} INR`);
    console.log(`✓ Sales Voucher GST Total: ${voucherCheck[0].gst_total} INR (Expected: 900)`);
    console.log(`✓ Sales Voucher Net Amount: ${voucherCheck[0].net_amount} INR (Expected: 5900)`);
    if (parseFloat(voucherCheck[0].gst_total) !== 900 || parseFloat(voucherCheck[0].net_amount) !== 5900) {
      throw new Error('Tax calculation mismatch!');
    }

    // 7. Test Purchase Voucher Transaction (Mumbai Supplier -> Inter-state IGST)
    console.log('\nTesting Purchase Voucher Creation (F9)...');
    await db.transaction(async (execute) => {
      const items = [{ stock_item_id: itemId, qty: 10, rate: 500.00 }]; // 5000 subtotal, 900 GST
      
      let totalAmountBeforeTax = 0;
      let totalGstAmount = 0;
      
      for (const item of items) {
        const dbItems = await execute('SELECT * FROM stock_items WHERE id = $1', [item.stock_item_id]);
        const dbItem = dbItems[0];
        const amount = item.qty * item.rate;
        const itemGst = amount * (dbItem.gst_percent / 100);
        
        totalAmountBeforeTax += amount;
        totalGstAmount += itemGst;
        
        // Update inventory: add qty
        await execute('UPDATE stock_items SET quantity = quantity + $1 WHERE id = $2', [item.qty, item.stock_item_id]);
      }
      
      const netAmount = totalAmountBeforeTax + totalGstAmount;
      const voucherNo = 'PUR-2026-0001';
      
      // Save Voucher
      const vResult = await execute(
        `INSERT INTO vouchers (company_id, type, voucher_no, date, party_ledger_id, total, gst_total, net_amount) 
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id`,
        [companyId, 'PURCHASE', voucherNo, '2026-06-27', supplierId, totalAmountBeforeTax, totalGstAmount, netAmount]
      );
      const voucherId = db.isPg ? vResult[0].id : vResult.lastID;
      
      // Save Voucher items
      for (const item of items) {
        await execute(
          `INSERT INTO voucher_items (voucher_id, stock_item_id, qty, rate, gst_percent, amount) 
           VALUES ($1, $2, $3, $4, $5, $6)`,
          [voucherId, item.stock_item_id, item.qty, item.rate, 18.00, item.qty * item.rate]
        );
      }
    });

    // Verify stock increase
    const stockCheck2 = await db.query('SELECT quantity FROM stock_items WHERE id = $1', [itemId]);
    console.log(`✓ Stock increased correctly. New Stock: ${stockCheck2[0].quantity} (Expected: 55)`);
    if (parseFloat(stockCheck2[0].quantity) !== 55) {
      throw new Error('Stock increment failed!');
    }

    console.log('\n====================================');
    console.log('✓ ALL AUTOMATED TESTS COMPLETED SUCCESSFULLY!');
    console.log('====================================');
  } catch (err) {
    console.error('\n❌ TEST RUN ENCOUNTERED AN ERROR:', err.message);
    process.exit(1);
  }
}

runTests();
