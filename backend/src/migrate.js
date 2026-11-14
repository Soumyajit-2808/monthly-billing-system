const fs = require("fs");
const path = require("path");
const pool = require("../db");

async function runMigrations() {
    try {
        const migrationsDir = path.resolve(__dirname, "../migrations");
        if (!fs.existsSync(migrationsDir)) {
            console.log("No migrations directory found.");
            return;
        }

        const files = fs.readdirSync(migrationsDir).filter(f => f.endsWith(".sql")).sort();
        for (const file of files) {
            console.log(`Applying migration: ${file}`);
            const sql = fs.readFileSync(path.join(migrationsDir, file), "utf8");
            await pool.query(sql);
            console.log(`Applied: ${file}`);
        }

        const cols = await pool.query(
            "SELECT column_name, data_type FROM information_schema.columns WHERE table_name = 'user_profiles' ORDER BY ordinal_position"
        );
        console.log("user_profiles columns:", cols.rows.map(r => `${r.column_name} (${r.data_type})`).join(", "));
    } catch (err) {
        console.error("Migration error:", err);
        process.exit(1);
    } finally {
        await pool.end();
    }
}

runMigrations();
