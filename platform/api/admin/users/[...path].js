/**
 * Handles:
 *   GET  /api/admin/users          (list)
 *   GET  /api/admin/users/:id
 *   POST /api/admin/users/:id/suspend
 *   POST /api/admin/users/:id/reactivate
 *   POST /api/admin/users/:id/refund
 */
import { wrapRoute } from '../../../lib/vercel.js';
import { handleAdmin } from '../../../routes/admin.js';

export const runtime = 'nodejs';

export default wrapRoute((req, res) => {
  const url = new URL(req.url, 'http://x');
  return handleAdmin(req, res, url.pathname);
});
