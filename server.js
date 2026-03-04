const path = require('path');
const express = require('express');

const downloadHandler = require('./api/download');
const streamHandler = require('./api/stream');

const app = express();

app.use(express.json({ limit: '1mb' }));
app.use(express.urlencoded({ extended: true }));
app.use(express.static(path.join(__dirname, 'public')));

app.options('/api/download', (req, res) => downloadHandler(req, res));
app.post('/api/download', (req, res) => downloadHandler(req, res));

app.options('/api/stream', (req, res) => streamHandler(req, res));
app.get('/api/stream', (req, res) => streamHandler(req, res));

app.get('/healthz', (_req, res) => {
  res.status(200).send('ok');
});

app.get('*', (_req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => {
  console.log(`Server running on port ${PORT}`);
});
