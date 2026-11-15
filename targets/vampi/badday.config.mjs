// badday config for VAmPI. Start both instances with `docker compose up -d --build` in this folder.
// VAMPI_URL picks the instance: http://localhost:5001 is the secure one, http://localhost:5002 the vulnerable one.
// The config registers two test users and logs them in, because VAmPI tokens expire after an hour.
const baseUrl = process.env.VAMPI_URL ?? 'http://localhost:5002'

const post = (path, body) =>
  fetch(baseUrl + path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }).then(r => r.json())

async function actor(username) {
  const password = 'badday-' + username
  await post('/users/v1/register', { username, password, email: username + '@example.test' })
  const { auth_token } = await post('/users/v1/login', { username, password })
  if (!auth_token) throw new Error(`VAmPI at ${baseUrl} gave ${username} no token. Call GET /createdb once after the containers start.`)
  return { headers: { Authorization: 'Bearer ' + auth_token } }
}

export default {
  baseUrl,
  actors: { alice: await actor('bdalice'), bob: await actor('bdbob') },
  resources: [{
    name: 'books',
    // A book has no id in the API. Its title is the lookup key, and the marker makes each title unique.
    idField: 'book_title',
    markerField: 'book_title',
    create: { method: 'POST', path: '/books/v1', body: { book_title: 'badday', secret: 'only the owner may read this' } },
    get: '/books/v1/:id',
    list: { path: '/books/v1', items: 'Books' },
    // The list of titles and owners is public by design. Only the secret of a book is private.
    public: ['list'],
  }],
}
