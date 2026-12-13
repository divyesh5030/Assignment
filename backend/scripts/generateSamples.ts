import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import PDFDocument from 'pdfkit';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const samplesDir = path.resolve(__dirname, '../../samples');

function buildPdf(draw: (doc: PDFKit.PDFDocument) => void): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: 'A4', margin: 50 });
    const chunks: Buffer[] = [];
    doc.on('data', (c: Buffer) => chunks.push(c));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
    draw(doc);
    doc.end();
  });
}

async function main(): Promise<void> {
  await fs.mkdir(samplesDir, { recursive: true });

  // Sample 1: Standard clean layout (Education)
  const sample1 = await buildPdf((doc) => {
    doc.fontSize(16).text('Heron Foundation Grant Application');
    doc.moveDown();
    doc.fontSize(11);
    doc.text('Organisation name: Bright Futures Learning Trust');
    doc.text('Registered charity no.: 1148921');
    doc.text('Title of your project: Community Numeracy & Reading Mentoring for Primary Pupils');
    doc.text('Amount requested: £45,000.00');
    doc.text('Total cost: £62,000.00');
    doc.text('Project start date: 11 January 2027');
    doc.text('Duration: 18 months');
    doc.text('Contact email: grants@brightfutures.org.uk');
    doc.moveDown();
    doc.text(
      'This literacy and numeracy programme supports 240 school students across six primary classrooms with weekly tutoring and reading materials.'
    );
  });
  await fs.writeFile(path.join(samplesDir, 'sample-01-standard-education.pdf'), sample1);

  // Sample 2: Complex multi-page layout with headers/footers, wrapped title, next-line value, 2 fields per line, multiple emails
  const sample2 = await buildPdf((doc) => {
    doc.fontSize(9).text('HERON REGIONAL GRANTS PROGRAMME 2027', 50, 30);
    doc.fontSize(11);
    doc.text('Name of organisation applying (lead body): Meadowside Wetland Conservation', 50, 90);
    doc.text('Charity no - SC048112', 50, 112);
    doc.text('Project title:', 50, 134);
    doc.text('Restoring Urban River Wetlands and', 50, 150);
    doc.text('Volunteer Biodiversity Corridors', 50, 166);
    doc.text('Funding sought:', 50, 195);
    doc.text('GBP 12 500', 50, 211);
    doc.text('Project budget: £28,000', 50, 235);
    doc.text('Start date: 1st October 2027', 50, 260);
    doc.text('Project length: 1.5 years', 320, 260);
    doc.fontSize(9).text('Page 1 of 2 - Confidential', 50, 770);

    doc.addPage();
    doc.fontSize(9).text('HERON REGIONAL GRANTS PROGRAMME 2027', 50, 30);
    doc.fontSize(11);
    doc.text('General enquiries: info@heron-portal.org', 50, 90);
    doc.text('Contact email: sarah.jones@meadowside-wetlands.org', 50, 115);
    doc.moveDown();
    doc.text(
      'Our conservation team and volunteers will plant native trees, restore river habitat, and boost climate sustainability.',
      50,
      150
    );
    doc.fontSize(9).text('Page 2 of 2 - Confidential', 50, 770);
  });
  await fs.writeFile(path.join(samplesDir, 'sample-02-complex-layout.pdf'), sample2);

  // Sample 3: Odd date formats, USD currency, computed duration from start & end dates (Arts & culture)
  const sample3 = await buildPdf((doc) => {
    doc.fontSize(14).text('Cultural Heritage Grant Submission');
    doc.moveDown();
    doc.fontSize(11);
    doc.text('Applicant: Harbour Youth Theatre Collective');
    doc.text('Charity number: 1190342');
    doc.text('Project: Youth Drama and Community Music Festival');
    doc.text('Amount sought: $25,500.50');
    doc.text('Start date: January 11, 2027');
    doc.text('End date: July 11, 2028');
    doc.text('Email: director@harbourtheatre.org');
    doc.moveDown();
    doc.text('Annual youth drama, music, creative exhibition, and cultural festival.');
  });
  await fs.writeFile(path.join(samplesDir, 'sample-03-odd-dates-usd.pdf'), sample3);

  // Sample 4: Missing fields & ambiguous dd/mm/yyyy (Health)
  const sample4 = await buildPdf((doc) => {
    doc.fontSize(12).text('Community Health Drop-In Proposal');
    doc.moveDown();
    doc.fontSize(11);
    doc.text('Organisation: Oakwood Wellbeing Hub');
    doc.text('Project title: Mental Health Counselling Drop-In Clinic');
    doc.text('Start date: 04/07/2027');
    doc.text('Duration: 2 years');
    doc.moveDown();
    doc.text('Providing free counselling, patient therapy, and mental health support.');
  });
  await fs.writeFile(path.join(samplesDir, 'sample-04-missing-fields.pdf'), sample4);

  // Sample 5: Blank PDF (no text)
  const sample5 = await buildPdf((doc) => {
    // Intentionally draw nothing
    doc.rect(50, 50, 10, 10);
  });
  await fs.writeFile(path.join(samplesDir, 'sample-05-blank.pdf'), sample5);

  console.log(`Generated 5 sample PDFs in ${samplesDir}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
