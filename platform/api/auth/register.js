import { wrapRoute } from '../../lib/vercel.js';
import { handleAuth } from '../../routes/auth.js';
export const runtime = 'nodejs';
export default wrapRoute((req, res) => handleAuth(req, res, '/api/auth/register'));
