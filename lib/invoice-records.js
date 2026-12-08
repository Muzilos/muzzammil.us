import { supportInvoice } from './support-invoice-record.js';
import { cleanupInvoice } from './cleanup-invoice-record.js';

// Server-only records: each private token grants access to its own invoice.
export const invoiceRecords = [supportInvoice, cleanupInvoice];
