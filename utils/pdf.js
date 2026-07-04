const PDFDocument = require('pdfkit');

function generateInvoicePDF(res, voucher, company, party, items) {
  const doc = new PDFDocument({ margin: 50, size: 'A4' });

  // Stream the PDF straight to the Express response
  doc.pipe(res);

  // Colors
  const darkBlue = '#1a1f2e';
  const gray = '#4b5563';
  const lightGray = '#f3f4f6';

  // --- HEADER SECTION ---
  doc
    .fillColor(darkBlue)
    .font('Helvetica-Bold')
    .fontSize(22)
    .text(voucher.type === 'SALES' ? 'TAX INVOICE' : 'PURCHASE ENTRY RECORD', 50, 50);

  doc
    .fontSize(10)
    .font('Helvetica')
    .fillColor(gray)
    .text(`Invoice No: ${voucher.voucher_no}`, 50, 75)
    .text(`Date: ${new Date(voucher.date).toLocaleDateString('en-IN')}`, 50, 90);

  // --- COMPANY & PARTY DETAILS ---
  doc.rect(50, 115, 240, 100).stroke();
  doc.rect(305, 115, 240, 100).stroke();

  // Billed From (Company)
  doc
    .fillColor(darkBlue)
    .font('Helvetica-Bold')
    .fontSize(11)
    .text('Billed From (Seller):', 60, 125)
    .fontSize(12)
    .text(company.name, 60, 140)
    .fontSize(9)
    .font('Helvetica')
    .fillColor(gray)
    .text(`GSTIN: ${company.gstin || 'N/A'}`, 60, 160)
    .text(`State: ${company.state}`, 60, 175)
    .text(`Financial Year: ${company.financial_year_start}`, 60, 190);

  // Billed To (Party)
  doc
    .fillColor(darkBlue)
    .font('Helvetica-Bold')
    .fontSize(11)
    .text(voucher.type === 'SALES' ? 'Billed To (Buyer):' : 'Received From (Supplier):', 315, 125)
    .fontSize(12)
    .text(party.name, 315, 140)
    .fontSize(9)
    .font('Helvetica')
    .fillColor(gray)
    .text(`GSTIN: ${party.gstin || 'N/A'}`, 315, 160)
    .text(`State: ${party.state || 'N/A'}`, 315, 175);

  // --- ITEMS TABLE HEADER ---
  const tableTop = 240;
  doc
    .rect(50, tableTop, 495, 20)
    .fill(darkBlue);

  doc
    .fillColor('#ffffff')
    .font('Helvetica-Bold')
    .fontSize(9)
    .text('S.No', 60, tableTop + 6)
    .text('Item Description', 100, tableTop + 6)
    .text('SKU', 250, tableTop + 6)
    .text('Qty', 310, tableTop + 6, { width: 40, align: 'right' })
    .text('Rate', 360, tableTop + 6, { width: 50, align: 'right' })
    .text('GST %', 420, tableTop + 6, { width: 40, align: 'right' })
    .text('Amount (INR)', 470, tableTop + 6, { width: 70, align: 'right' });

  // --- ITEMS TABLE ROWS ---
  let currentY = tableTop + 20;
  doc.fillColor('#000000').font('Helvetica');

  items.forEach((item, index) => {
    // Zebra striping
    if (index % 2 === 1) {
      doc.rect(50, currentY, 495, 20).fill(lightGray);
    }

    doc
      .fillColor(darkBlue)
      .fontSize(9)
      .text(String(index + 1), 60, currentY + 6)
      .text(item.name || 'Stock Item', 100, currentY + 6)
      .text(item.sku || 'N/A', 250, currentY + 6)
      .text(Number(item.qty).toFixed(2), 310, currentY + 6, { width: 40, align: 'right' })
      .text(Number(item.rate).toFixed(2), 360, currentY + 6, { width: 50, align: 'right' })
      .text(`${Number(item.gst_percent)}%`, 420, currentY + 6, { width: 40, align: 'right' })
      .text(Number(item.amount).toFixed(2), 470, currentY + 6, { width: 70, align: 'right' });

    currentY += 20;
  });

  // Draw table bottom border
  doc.moveTo(50, currentY).lineTo(545, currentY).stroke();

  // --- TOTALS & GST DETAILS ---
  currentY += 15;

  // Determine GST type
  const isIntrastate = (company.state || '').toLowerCase() === (party.state || '').toLowerCase();
  const cgstAmount = isIntrastate ? voucher.gst_total / 2 : 0;
  const sgstAmount = isIntrastate ? voucher.gst_total / 2 : 0;
  const igstAmount = !isIntrastate ? voucher.gst_total : 0;

  const summaryX = 350;
  doc
    .fontSize(10)
    .font('Helvetica-Bold')
    .text('Subtotal (Before Tax):', summaryX, currentY, { width: 110, align: 'left' })
    .font('Helvetica')
    .text(Number(voucher.total).toFixed(2), 470, currentY, { width: 70, align: 'right' });

  if (isIntrastate) {
    currentY += 15;
    doc
      .text(`CGST (Central Tax):`, summaryX, currentY, { width: 110, align: 'left' })
      .text(cgstAmount.toFixed(2), 470, currentY, { width: 70, align: 'right' });

    currentY += 15;
    doc
      .text(`SGST (State Tax):`, summaryX, currentY, { width: 110, align: 'left' })
      .text(sgstAmount.toFixed(2), 470, currentY, { width: 70, align: 'right' });
  } else {
    currentY += 15;
    doc
      .text(`IGST (Integrated Tax):`, summaryX, currentY, { width: 110, align: 'left' })
      .text(igstAmount.toFixed(2), 470, currentY, { width: 70, align: 'right' });
  }

  currentY += 20;
  doc.rect(350, currentY - 5, 195, 25).fill(lightGray);

  doc
    .fillColor(darkBlue)
    .font('Helvetica-Bold')
    .text('Grand Total:', summaryX + 10, currentY + 2, { width: 100, align: 'left' })
    .text(`INR ${Number(voucher.net_amount).toFixed(2)}`, 470, currentY + 2, { width: 70, align: 'right' });

  // --- FOOTER & SIGNATURE ---
  doc
    .fillColor(gray)
    .font('Helvetica')
    .fontSize(8)
    .text('Terms & Conditions: Subject to jurisdiction of local courts. Payment due within terms.', 50, 700);

  doc
    .moveTo(350, 740)
    .lineTo(545, 740)
    .stroke();

  doc
    .fillColor(darkBlue)
    .font('Helvetica-Bold')
    .text(`For ${company.name}`, 350, 680, { width: 195, align: 'center' })
    .font('Helvetica')
    .text('Authorized Signatory', 350, 745, { width: 195, align: 'center' });

  doc.end();
}

module.exports = {
  generateInvoicePDF
};
