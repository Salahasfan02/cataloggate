/**
 * Unit tests for the pure logic: barcodes, parsing, vocabularies.
 *
 * Uses node:test so there is no test dependency to install or keep current.
 *   npm test
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import { isValidGtin, makeGtin, corruptGtin, gtinType, checkDigit } from '../src/lib/gtin.mjs';
import { parseCsv, csvToObjects, importProducts, isShopifyExport } from '../src/lib/import.mjs';
import { normaliseValue } from '../src/lib/vocabulary.mjs';
import { readImageSize } from '../src/lib/images.mjs';

// ---------------------------------------------------------------------------
test('GTIN: known-good barcodes validate', () => {
  // Real barcodes taken from the Open Food Facts data in this repo.
  for (const gtin of ['5060088700112', '0761234567898']) {
    assert.equal(isValidGtin(gtin), true, `${gtin} should be valid`);
  }
});

test('GTIN: a corrupted check digit fails', () => {
  const good = makeGtin(12345678901, 13);
  assert.equal(isValidGtin(good), true);
  assert.equal(isValidGtin(corruptGtin(good)), false);
  // Corruption must not change the length, or we would be testing the wrong rule.
  assert.equal(corruptGtin(good).length, good.length);
});

test('GTIN: rejects wrong lengths and non-digits', () => {
  for (const bad of ['', '123', '12345678901', 'abcdefghijklm', '5060088700112x']) {
    assert.equal(isValidGtin(bad), false, `${bad} should be invalid`);
  }
});

test('GTIN: type is derived from length', () => {
  assert.equal(gtinType('12345678'), 'GTIN-8');
  assert.equal(gtinType('123456789012'), 'UPC-A');
  assert.equal(gtinType('1234567890123'), 'EAN-13');
  assert.equal(gtinType('12345678901234'), 'GTIN-14');
  assert.equal(gtinType('123'), null);
});

test('GTIN: check digit matches the published example', () => {
  // EAN-13 4006381333931: body 400638133393 -> check digit 1.
  assert.equal(checkDigit('400638133393'), 1);
});

// ---------------------------------------------------------------------------
test('CSV: quoted commas, escaped quotes and embedded newlines survive', () => {
  const csv = 'a,b,c\n1,"has, comma","say ""hi"""\n2,"line\nbreak",z';
  const rows = parseCsv(csv);
  assert.equal(rows.length, 3);
  assert.deepEqual(rows[1], ['1', 'has, comma', 'say "hi"']);
  assert.equal(rows[2][1], 'line\nbreak');
});

test('CSV: a byte-order mark does not corrupt the first header', () => {
  const { headers } = csvToObjects('﻿title,price\nThing,10');
  assert.equal(headers[0], 'title');
});

test('CSV: blank rows are dropped', () => {
  assert.equal(parseCsv('a,b\n1,2\n\n3,4\n').length, 3);
});

// ---------------------------------------------------------------------------
test('Shopify: detected, grouped by handle, images collected across rows', () => {
  const csv = [
    'Handle,Title,Body (HTML),Vendor,Type,Option1 Name,Option1 Value,Variant SKU,Variant Price,Variant Compare At Price,Variant Barcode,Image Src,Status',
    'mug,Enamel Mug,<p>Nice mug.</p>,Northbound,Drinkware,Colour,White,NB-1,18.00,24.00,0761234567898,https://x.test/1.jpg,active',
    'mug,,,,,Colour,Black,NB-2,18.00,24.00,0761234567904,https://x.test/2.jpg,active',
    'mug,,,,,,,,,,,https://x.test/3.jpg,active',
  ].join('\n');

  const { headers } = csvToObjects(csv);
  assert.equal(isShopifyExport(headers), true);

  const { products, format } = importProducts(csv);
  assert.equal(format, 'shopify');
  assert.equal(products.length, 1, 'variant rows are one product');
  assert.equal(products[0].images.length, 3, 'image-only rows still contribute');
  assert.equal(products[0].brand, 'Northbound');
  assert.equal(products[0].msrp, 24);
});

test('Shopify: an empty compare-at price is null, never zero', () => {
  // Number('') is 0 and passes isFinite, which made a blank MSRP read as
  // $0.00 and wrongly trip "selling price exceeds MSRP".
  const csv = [
    'Handle,Title,Vendor,Variant Price,Variant Compare At Price,Variant Barcode,Image Src,Status',
    'x,Thing,Brand,10.00,,0761234567898,https://x.test/1.jpg,active',
  ].join('\n');
  assert.equal(importProducts(csv).products[0].msrp, null);
});

test('Shopify: a non-active product is flagged, not silently imported', () => {
  // Needs at least two marker columns to be recognised as a Shopify export;
  // a real export always carries the full set.
  const csv = [
    'Handle,Title,Body (HTML),Vendor,Variant SKU,Variant Price,Variant Barcode,Image Src,Status',
    'x,Draft Thing,<p>Copy.</p>,Brand,SKU-1,10.00,0761234567898,https://x.test/1.jpg,draft',
  ].join('\n');

  const { format, warnings } = importProducts(csv);
  assert.equal(format, 'shopify');
  assert.ok(warnings.some((w) => /draft/i.test(w)), 'draft status should warn');
});

// ---------------------------------------------------------------------------
test('Generic CSV: header aliases map onto the schema', () => {
  const csv = [
    'Product Name,Vendor,RRP,Sale Price,Barcode,Colour,Image URL',
    'Canvas Tote,Harbour,45,32.50,0761234567898,Navy,https://x.test/a.jpg|https://x.test/b.jpg',
  ].join('\n');

  const { products, format } = importProducts(csv);
  assert.equal(format, 'csv');
  const [p] = products;
  assert.equal(p.title, 'Canvas Tote');
  assert.equal(p.brand, 'Harbour');
  assert.equal(p.price, 32.5, 'Sale Price is the selling price');
  assert.equal(p.msrp, 45, 'RRP is the reference price');
  assert.equal(p.images.length, 2, 'pipe-separated images split');
});

test('Import: bad input returns an error instead of throwing', () => {
  assert.match(importProducts('{not json').error, /Invalid JSON/);
  assert.match(importProducts('').error, /Nothing to import/);
  assert.ok(importProducts('nope,nope\n1,2').error, 'a CSV with no title column errors');
});

test('Import: JSON accepts a single object or an array', () => {
  assert.equal(importProducts('{"title":"One"}').products.length, 1);
  assert.equal(importProducts('[{"title":"One"},{"title":"Two"}]').products.length, 2);
});

// ---------------------------------------------------------------------------
test('Vocabulary: canonical values pass, variants normalise', () => {
  assert.equal(normaliseValue('color', 'Navy').status, 'accepted');
  assert.equal(normaliseValue('color', 'navy').status, 'normalisable');
  assert.equal(normaliseValue('color', 'Charcoal').canonical, 'Grey');
  assert.equal(normaliseValue('size', 'medium').canonical, 'M');
  assert.equal(normaliseValue('size', '2XL').canonical, 'XXL');
});

test('Vocabulary: unrecognised values are not guessed at', () => {
  assert.equal(normaliseValue('color', 'Seafoam Dream').status, 'unknown');
  assert.equal(normaliseValue('color', 'Seafoam Dream').canonical, null);
});

test('Vocabulary: Ivory is not folded into White', () => {
  // They are different colours to a customer; mapping one to the other would
  // be introducing a data defect rather than fixing one.
  assert.equal(normaliseValue('color', 'Ivory').status, 'accepted');
  assert.equal(normaliseValue('color', 'Ivory').canonical, 'Ivory');
});

test('Vocabulary: numeric sizes are legitimate', () => {
  for (const size of ['42', '32/34', '10.5']) {
    assert.equal(normaliseValue('size', size).status, 'accepted', `${size} should pass`);
  }
});

// ---------------------------------------------------------------------------
test('Images: dimensions are read from file headers', () => {
  // Minimal PNG: signature + IHDR declaring 1234 x 567.
  const png = Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    Buffer.from([0, 0, 0, 13]),
    Buffer.from('IHDR'),
    (() => { const b = Buffer.alloc(8); b.writeUInt32BE(1234, 0); b.writeUInt32BE(567, 4); return b; })(),
  ]);
  assert.deepEqual(readImageSize(png), { width: 1234, height: 567, format: 'png' });

  const gif = Buffer.concat([
    Buffer.from('GIF89a'),
    (() => { const b = Buffer.alloc(4); b.writeUInt16LE(640, 0); b.writeUInt16LE(480, 2); return b; })(),
  ]);
  assert.deepEqual(readImageSize(gif), { width: 640, height: 480, format: 'gif' });
});

test('Images: unrecognised bytes return null rather than a guess', () => {
  assert.equal(readImageSize(Buffer.from('this is not an image at all')), null);
});
