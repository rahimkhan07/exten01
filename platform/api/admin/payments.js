import { wrapRoute } from '../../lib/vercel.js';
import { handleAdmin } from '../../routes/admin.js';
export const runtime = 'nodejs';
export default wrapRoute((req, res) => handleAdmin(req, res, '/api/admin/payments'));
