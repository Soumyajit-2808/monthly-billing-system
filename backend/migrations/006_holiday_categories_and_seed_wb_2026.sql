-- Migration: 006_holiday_categories_and_seed_wb_2026.sql
-- Description: Extends holidays table with category, source_notification, and is_awc_holiday columns.
--              Seeds verified West Bengal 2026 gazetted public holidays and sectional holidays.

ALTER TABLE holidays ADD COLUMN IF NOT EXISTS category VARCHAR(50) DEFAULT 'public';
ALTER TABLE holidays ADD COLUMN IF NOT EXISTS source_notification VARCHAR(255) DEFAULT 'WB Finance Dept Notification under N.I. Act';
ALTER TABLE holidays ADD COLUMN IF NOT EXISTS is_awc_holiday BOOLEAN DEFAULT TRUE;

CREATE INDEX IF NOT EXISTS idx_holidays_date ON holidays (holiday_date);
CREATE INDEX IF NOT EXISTS idx_holidays_awc ON holidays (is_awc_holiday);

-- Seed verified West Bengal 2026 holidays
INSERT INTO holidays (holiday_date, name, is_default, category, source_notification, is_awc_holiday)
VALUES
    ('2026-01-23', 'Netaji Subhas Chandra Bose Birthday', true, 'public', 'WB Finance Dept Notification under N.I. Act', true),
    ('2026-01-26', 'Republic Day', true, 'public', 'WB Finance Dept Notification under N.I. Act', true),
    ('2026-01-28', 'Saraswati Puja (Sri Panchami)', true, 'state_gov', 'WB Finance Dept State Holiday Notification', true),
    ('2026-03-03', 'Doljatra (Holi)', true, 'public', 'WB Finance Dept Notification under N.I. Act', true),
    ('2026-03-21', 'Id-ul-Fitr', true, 'public', 'WB Finance Dept Notification under N.I. Act', true),
    ('2026-04-01', 'Mahavir Jayanti', false, 'sectional', 'WB Finance Dept Sectional Holiday Notification', false),
    ('2026-04-03', 'Good Friday', true, 'public', 'WB Finance Dept Notification under N.I. Act', true),
    ('2026-04-14', 'Dr. B.R. Ambedkar Birthday', true, 'public', 'WB Finance Dept Notification under N.I. Act', true),
    ('2026-04-15', 'Bengali New Year Day (Nababarsha)', true, 'public', 'WB Finance Dept Notification under N.I. Act', true),
    ('2026-05-01', 'May Day (Labour Day)', true, 'public', 'WB Finance Dept Notification under N.I. Act', true),
    ('2026-05-09', 'Rabindranath Tagore Birthday', true, 'state_gov', 'WB Finance Dept State Holiday Notification', true),
    ('2026-05-28', 'Id-uz-Zoha (Bakrid)', true, 'public', 'WB Finance Dept Notification under N.I. Act', true),
    ('2026-06-26', 'Muharram', true, 'public', 'WB Finance Dept Notification under N.I. Act', true),
    ('2026-08-15', 'Independence Day', true, 'public', 'WB Finance Dept Notification under N.I. Act', true),
    ('2026-09-04', 'Janmashtami', true, 'public', 'WB Finance Dept Notification under N.I. Act', true),
    ('2026-10-02', 'Mahatma Gandhi Birthday', true, 'public', 'WB Finance Dept Notification under N.I. Act', true),
    ('2026-10-18', 'Durga Puja (Maha Saptami)', true, 'public', 'WB Finance Dept Notification under N.I. Act', true),
    ('2026-10-19', 'Durga Puja (Maha Ashtami)', true, 'public', 'WB Finance Dept Notification under N.I. Act', true),
    ('2026-10-20', 'Durga Puja (Maha Nabami)', true, 'public', 'WB Finance Dept Notification under N.I. Act', true),
    ('2026-10-21', 'Vijaya Dashami', true, 'public', 'WB Finance Dept Notification under N.I. Act', true),
    ('2026-10-25', 'Lakshmi Puja', true, 'public', 'WB Finance Dept Notification under N.I. Act', true),
    ('2026-11-08', 'Kali Puja / Diwali', true, 'public', 'WB Finance Dept Notification under N.I. Act', true),
    ('2026-11-10', 'Bhatridwitiya', true, 'state_gov', 'WB Finance Dept State Holiday Notification', true),
    ('2026-11-15', 'Chhath Puja', false, 'sectional', 'WB Finance Dept Sectional Holiday Notification', false),
    ('2026-11-24', 'Guru Nanak Birthday', true, 'public', 'WB Finance Dept Notification under N.I. Act', true),
    ('2026-12-25', 'Christmas Day', true, 'public', 'WB Finance Dept Notification under N.I. Act', true)
ON CONFLICT (holiday_date) DO UPDATE SET
    name = EXCLUDED.name,
    is_default = EXCLUDED.is_default,
    category = EXCLUDED.category,
    source_notification = EXCLUDED.source_notification,
    is_awc_holiday = EXCLUDED.is_awc_holiday;
