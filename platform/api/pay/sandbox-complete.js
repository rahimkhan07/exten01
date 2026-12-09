import { wrapRoute } from '../../lib/vercel.js';
import { handlePayments } from '../../routes/payments.js';
export const runtime = 'nodejs';
export default wrapRoute((req, res) => handlePayments(req, res, '/api/pay/sandbox-complete'));
