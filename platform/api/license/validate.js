import { wrapRoute } from '../../lib/vercel.js';
import { handleLicense } from '../../routes/license.js';
export const runtime = 'nodejs';
export default wrapRoute((req, res) => handleLicense(req, res, '/api/license/validate'));
