import { wrapRoute } from '../../lib/vercel.js';
import { handleAdmin } from '../../routes/admin.js';
export const runtime = 'nodejs';
// handles both /api/admin/users  and  /api/admin/users/:id
export default wrapRoute((req, res) => {
  const url = new URL(req.url, 'http://x');
  return handleAdmin(req, res, url.pathname);
});
