const fs = require('fs');
const { Pool } = require('pg');
require('dotenv').config();

async function migrate(){
  const sql = fs.readFileSync(__dirname + '/../migrations/init.sql', 'utf8');
  const pool = new Pool({ connectionString: process.env.DATABASE_URL });
  try{
    console.log('Running migrations...');
    await pool.query(sql);
    console.log('Migrations applied.');
    await pool.end();
    process.exit(0);
  }catch(err){
    console.error('Migration error', err);
    process.exit(1);
  }
}

migrate();
