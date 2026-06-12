require('dotenv').config();

const app       = require('./app');
const connectDB = require('./config/db');

const PORT = process.env.PORT || 3000;

const start = async () => {
  await connectDB();

  app.listen(PORT, () => {
    console.log(`\n🚀  Three-Way Match Engine running on http://localhost:${PORT}`);
    console.log(`    Health: http://localhost:${PORT}/health`);
    console.log(`    Upload: POST http://localhost:${PORT}/api/documents/upload`);
    console.log(`    Match:  GET  http://localhost:${PORT}/api/match/:poNumber\n`);
  });
};

start();
