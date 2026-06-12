const mongoose = require('mongoose');

const connectDB = async () => {
  const uri = process.env.MONGODB_URI;

  if (!uri) {
    console.error(
      '❌  MONGODB_URI is not set. Please add it to your .env file.\n' +
      '    Example: MONGODB_URI=mongodb://localhost:27017/three_way_match'
    );
    process.exit(1);
  }

  try {
    const conn = await mongoose.connect(uri);
    console.log(`✅  MongoDB connected: ${conn.connection.host}`);
  } catch (err) {
    console.error(
      `❌  MongoDB connection failed: ${err.message}\n` +
      '    Make sure your MongoDB instance is running and the URI is correct.'
    );
    process.exit(1);
  }
};

module.exports = connectDB;
