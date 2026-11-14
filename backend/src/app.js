const path = require("path");
require("dotenv").config({ path: path.resolve(__dirname, "../.env") });

const express = require("express");
const healthRouter = require("./routes/health.routes");
const dbRouter = require("./routes/db.routes");
const usersRouter = require("./routes/users.routes");
const monthsRouter = require("./routes/months.routes");
const dailyRecordsRouter = require("./routes/daily-records.routes");
const billingRouter = require("./routes/billing.routes");
const holidaysRouter = require("./routes/holidays.routes");

const app = express();

app.use(express.json());

app.get("/", (req, res) => {
	res.send("Monthly Billing System API is running");
});

app.use("/api/health", healthRouter);

app.use("/api/db", dbRouter);

app.use("/api/users", usersRouter);

app.use("/api/holidays", holidaysRouter);

app.use("/api/months", monthsRouter);

app.use("/api/months/:monthId/daily-records", dailyRecordsRouter);

app.use("/api/months/:monthId/summary", billingRouter);

app.use("/api/billing", billingRouter);

module.exports = app;
