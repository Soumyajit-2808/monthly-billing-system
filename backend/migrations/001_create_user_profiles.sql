-- Migration: 001_create_user_profiles.sql
-- Description: Creates user_profiles table for Anganwadi Centre and administrative information

CREATE TABLE IF NOT EXISTS user_profiles (
    id SERIAL PRIMARY KEY,
    user_id INTEGER UNIQUE NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    centre_name VARCHAR(255),
    centre_no VARCHAR(50),
    awc_code VARCHAR(50),
    worker_name VARCHAR(255),
    project_name VARCHAR(255),
    gram_panchayat VARCHAR(255),
    block VARCHAR(255),
    district VARCHAR(255),
    bank_account_number VARCHAR(100),
    bank_name VARCHAR(255),
    branch_name VARCHAR(255),
    ifsc_code VARCHAR(50),
    created_at TIMESTAMP WITHOUT TIME ZONE DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP WITHOUT TIME ZONE DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_user_profiles_user_id ON user_profiles(user_id);
