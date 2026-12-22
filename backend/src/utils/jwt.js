const jwt = require("jsonwebtoken");
require("dotenv").config();

function generateToken(user) {
	const rawVersion = user && user.token_version;
	const tokenVersion = Number.isInteger(rawVersion) && rawVersion > 0
		? rawVersion
		: 1;

	return jwt.sign(
		{
			userId: user.id,
			email: user.email,
			tokenVersion,
		},
		process.env.JWT_SECRET,
		{
			expiresIn: "24h",
		},
	);
}

module.exports = {
	generateToken,
};
