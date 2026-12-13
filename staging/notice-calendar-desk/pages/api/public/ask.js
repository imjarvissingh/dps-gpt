import { searchPublicKnowledge } from '../../../lib/public/knowledge.js';

export const config = { api: { bodyParser: { sizeLimit: '8kb' } } };

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return res.status(405).json({ error: 'Method not allowed.' });
  }

  const body = req.body;
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return res.status(400).json({ error: 'Invalid request.' });
  }

  const question = typeof body.question === 'string' ? body.question.trim() : '';
  const category = typeof body.category === 'string' && body.category ? body.category : null;
  if (!question || question.length > 500) {
    return res.status(400).json({ error: 'Please enter a question of up to 500 characters.' });
  }

  const out = searchPublicKnowledge(question, { category });
  return res.status(200).json({
    status: out.status,
    answer: out.answer,
    isFictionalDemo: true,
    sources: out.matches.map((m) => ({
      id: m.id,
      category: m.category,
      title: m.title,
      source: m.source,
      updatedAt: m.updatedAt
    }))
  });
}
