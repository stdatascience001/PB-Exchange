import { sql } from './client.js';

export async function runMigrations() {
  console.log('--- Running PB Exchange Schema Migrations ---');

  const ddl = `
    CREATE TABLE IF NOT EXISTS roles (
      id SERIAL PRIMARY KEY,
      name VARCHAR(50) NOT NULL UNIQUE,
      description TEXT,
      created_at TIMESTAMP NOT NULL DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS users (
      id SERIAL PRIMARY KEY,
      username VARCHAR(60) NOT NULL UNIQUE,
      password_hash VARCHAR(255) NOT NULL,
      role_id INTEGER NOT NULL REFERENCES roles(id),
      is_active BOOLEAN NOT NULL DEFAULT TRUE,
      last_login_at TIMESTAMP,
      created_at TIMESTAMP NOT NULL DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS blocked_ips (
      id SERIAL PRIMARY KEY,
      ip_address VARCHAR(45) NOT NULL UNIQUE,
      reason TEXT,
      blocked_by INTEGER NOT NULL REFERENCES users(id),
      is_active BOOLEAN NOT NULL DEFAULT TRUE,
      created_at TIMESTAMP NOT NULL DEFAULT NOW(),
      unblocked_at TIMESTAMP
    );
    -- Login security: auto-blocks (3 wrong logins) have no admin behind them, and the Access
    -- Block list shows Party / Added / Updated.
    ALTER TABLE blocked_ips ALTER COLUMN blocked_by DROP NOT NULL;
    ALTER TABLE blocked_ips ADD COLUMN IF NOT EXISTS party_name VARCHAR(100) NOT NULL DEFAULT '-';
    ALTER TABLE blocked_ips ADD COLUMN IF NOT EXISTS added_by VARCHAR(100) NOT NULL DEFAULT 'SYSTEM';
    ALTER TABLE blocked_ips ADD COLUMN IF NOT EXISTS updated_by VARCHAR(100) NOT NULL DEFAULT 'SYSTEM';
    ALTER TABLE blocked_ips ADD COLUMN IF NOT EXISTS updated_at TIMESTAMP NOT NULL DEFAULT NOW();
    ALTER TABLE blocked_ips ADD COLUMN IF NOT EXISTS expires_at TIMESTAMP;

    CREATE TABLE IF NOT EXISTS shifts (
      id SERIAL PRIMARY KEY,
      name VARCHAR(100) NOT NULL,
      open_date VARCHAR(10) NOT NULL,
      is_next_day BOOLEAN NOT NULL DEFAULT FALSE,
      status VARCHAR(20) NOT NULL DEFAULT 'OPEN',
      declared_number VARCHAR(10),
      created_at TIMESTAMP NOT NULL DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS shifts_date_idx ON shifts(open_date, status);
    ALTER TABLE shifts ADD COLUMN IF NOT EXISTS shift_for VARCHAR(20) NOT NULL DEFAULT 'BOTH';
    ALTER TABLE shifts ADD COLUMN IF NOT EXISTS is_active BOOLEAN NOT NULL DEFAULT TRUE;
    ALTER TABLE shifts ADD COLUMN IF NOT EXISTS updated_by VARCHAR(100) NOT NULL DEFAULT 'A100';
    ALTER TABLE shifts ADD COLUMN IF NOT EXISTS updated_at TIMESTAMP NOT NULL DEFAULT NOW();
    -- Shifts page drag & drop order (0 = never ordered)
    ALTER TABLE shifts ADD COLUMN IF NOT EXISTS sort_order INTEGER NOT NULL DEFAULT 0;
    -- Edit Shift popup's Time/Config/Company Config/Enable-Disable tabs
    ALTER TABLE shifts ADD COLUMN IF NOT EXISTS fanter_panel_time VARCHAR(8) NOT NULL DEFAULT '00:00:00';
    ALTER TABLE shifts ADD COLUMN IF NOT EXISTS main_jantri_time VARCHAR(8) NOT NULL DEFAULT '00:00:00';
    ALTER TABLE shifts ADD COLUMN IF NOT EXISTS apply_shift_config BOOLEAN NOT NULL DEFAULT FALSE;
    ALTER TABLE shifts ADD COLUMN IF NOT EXISTS d_rate NUMERIC(5, 2) NOT NULL DEFAULT 0.00;
    ALTER TABLE shifts ADD COLUMN IF NOT EXISTS d_commission NUMERIC(5, 2) NOT NULL DEFAULT 0.00;
    ALTER TABLE shifts ADD COLUMN IF NOT EXISTS a_rate NUMERIC(5, 2) NOT NULL DEFAULT 0.00;
    ALTER TABLE shifts ADD COLUMN IF NOT EXISTS a_commission NUMERIC(5, 2) NOT NULL DEFAULT 0.00;
    ALTER TABLE shifts ADD COLUMN IF NOT EXISTS tax NUMERIC(5, 2) NOT NULL DEFAULT 0.00;
    ALTER TABLE shifts ADD COLUMN IF NOT EXISTS transaction_capping BOOLEAN NOT NULL DEFAULT FALSE;
    ALTER TABLE shifts ADD COLUMN IF NOT EXISTS collection_round_off NUMERIC(12, 2) NOT NULL DEFAULT 0.00;
    ALTER TABLE shifts ADD COLUMN IF NOT EXISTS check_lagai_before_declare BOOLEAN NOT NULL DEFAULT FALSE;
    ALTER TABLE shifts ADD COLUMN IF NOT EXISTS create_vapsi BOOLEAN NOT NULL DEFAULT TRUE;
    ALTER TABLE shifts ADD COLUMN IF NOT EXISTS result_web_shift_id INTEGER NOT NULL DEFAULT 0;
    ALTER TABLE shifts ADD COLUMN IF NOT EXISTS auto_company_transaction_active BOOLEAN NOT NULL DEFAULT FALSE;
    ALTER TABLE shifts ADD COLUMN IF NOT EXISTS company_url VARCHAR(255) NOT NULL DEFAULT '';
    ALTER TABLE shifts ADD COLUMN IF NOT EXISTS company_shift_id INTEGER NOT NULL DEFAULT 0;
    ALTER TABLE shifts ADD COLUMN IF NOT EXISTS company_username VARCHAR(100) NOT NULL DEFAULT '';
    ALTER TABLE shifts ADD COLUMN IF NOT EXISTS company_password VARCHAR(100) NOT NULL DEFAULT '';
    ALTER TABLE shifts ADD COLUMN IF NOT EXISTS company_d_rate NUMERIC(5, 2) NOT NULL DEFAULT 0.00;
    ALTER TABLE shifts ADD COLUMN IF NOT EXISTS company_d_comm NUMERIC(5, 2) NOT NULL DEFAULT 0.00;
    ALTER TABLE shifts ADD COLUMN IF NOT EXISTS company_a_rate NUMERIC(5, 2) NOT NULL DEFAULT 0.00;
    ALTER TABLE shifts ADD COLUMN IF NOT EXISTS company_a_comm NUMERIC(5, 2) NOT NULL DEFAULT 0.00;
    ALTER TABLE shifts ADD COLUMN IF NOT EXISTS company_tax NUMERIC(5, 2) NOT NULL DEFAULT 0.00;
    ALTER TABLE shifts ADD COLUMN IF NOT EXISTS company_remark VARCHAR(255) NOT NULL DEFAULT '';
    -- Company Config listing: its own Allow flag and its own last-update stamp (separate from
    -- Auto Company Transaction and from the shift row's updated_by/updated_at)
    ALTER TABLE shifts ADD COLUMN IF NOT EXISTS company_allow BOOLEAN NOT NULL DEFAULT TRUE;
    ALTER TABLE shifts ADD COLUMN IF NOT EXISTS company_updated_by VARCHAR(100) NOT NULL DEFAULT '';
    ALTER TABLE shifts ADD COLUMN IF NOT EXISTS company_updated_at TIMESTAMP;

    CREATE TABLE IF NOT EXISTS shift_role_config (
      id SERIAL PRIMARY KEY,
      shift_id INTEGER NOT NULL REFERENCES shifts(id) ON DELETE CASCADE,
      role_id INTEGER NOT NULL REFERENCES roles(id),
      open_time VARCHAR(8) NOT NULL,
      close_time VARCHAR(8) NOT NULL,
      is_active BOOLEAN NOT NULL DEFAULT TRUE,
      CONSTRAINT unique_shift_role UNIQUE(shift_id, role_id)
    );
    -- Live "Shift Timing list" per-row stamps (AddedBy/AddedDate/UpdatedBy/UpdatedDate);
    -- null on rows saved before these columns existed
    ALTER TABLE shift_role_config ADD COLUMN IF NOT EXISTS added_by VARCHAR(100);
    ALTER TABLE shift_role_config ADD COLUMN IF NOT EXISTS added_at TIMESTAMP;
    ALTER TABLE shift_role_config ADD COLUMN IF NOT EXISTS updated_by VARCHAR(100);
    ALTER TABLE shift_role_config ADD COLUMN IF NOT EXISTS updated_at TIMESTAMP;

    CREATE TABLE IF NOT EXISTS operator_shift_permissions (
      id SERIAL PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id),
      shift_id INTEGER NOT NULL REFERENCES shifts(id),
      shift_date VARCHAR(10) NOT NULL,
      can_allow BOOLEAN NOT NULL DEFAULT TRUE,
      can_add BOOLEAN NOT NULL DEFAULT TRUE,
      can_edit BOOLEAN NOT NULL DEFAULT FALSE,
      can_delete BOOLEAN NOT NULL DEFAULT FALSE,
      can_export BOOLEAN NOT NULL DEFAULT FALSE,
      data_scope VARCHAR(10) NOT NULL DEFAULT 'SELF',
      expires_at TIMESTAMP,
      created_at TIMESTAMP NOT NULL DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS shift_cycles (
      id SERIAL PRIMARY KEY,
      shift_id INTEGER NOT NULL REFERENCES shifts(id),
      cycle_date VARCHAR(10) NOT NULL,
      status VARCHAR(20) NOT NULL DEFAULT 'OPEN',
      declared_number VARCHAR(10),
      total_collected NUMERIC(14, 2) NOT NULL DEFAULT 0.00,
      total_payout NUMERIC(14, 2) NOT NULL DEFAULT 0.00,
      created_at TIMESTAMP NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMP NOT NULL DEFAULT NOW(),
      CONSTRAINT unique_shift_cycle UNIQUE(shift_id, cycle_date)
    );

    CREATE TABLE IF NOT EXISTS agents (
      id SERIAL PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id),
      agent_name VARCHAR(100) NOT NULL,
      parent_agent_id INTEGER,
      commission_rate NUMERIC(5, 2) NOT NULL DEFAULT 0.00,
      hissa_percentage NUMERIC(5, 2) NOT NULL DEFAULT 0.00,
      contact_number VARCHAR(20),
      created_at TIMESTAMP NOT NULL DEFAULT NOW()
    );
    ALTER TABLE agents ADD COLUMN IF NOT EXISTS main_agent_name VARCHAR(100);
    ALTER TABLE agents ADD COLUMN IF NOT EXISTS parent_agent_name VARCHAR(100);
    ALTER TABLE agents ADD COLUMN IF NOT EXISTS updated_by VARCHAR(50) NOT NULL DEFAULT 'A100';
    ALTER TABLE agents ADD COLUMN IF NOT EXISTS updated_at TIMESTAMP NOT NULL DEFAULT NOW();

    CREATE TABLE IF NOT EXISTS ledgers (
      id SERIAL PRIMARY KEY,
      party_name VARCHAR(100) NOT NULL UNIQUE,
      real_name VARCHAR(100),
      group_name VARCHAR(100),
      agent_id INTEGER REFERENCES agents(id),
      distributor_id INTEGER,
      telegram VARCHAR(100),
      mobile VARCHAR(20),
      dara_rate NUMERIC(8, 2) NOT NULL DEFAULT 90.00,
      akhar_rate NUMERIC(8, 2) NOT NULL DEFAULT 9.00,
      commission_rate NUMERIC(5, 2) NOT NULL DEFAULT 0.00,
      hissa_percentage NUMERIC(5, 2) NOT NULL DEFAULT 0.00,
      bet_limit NUMERIC(12, 2) NOT NULL DEFAULT 0.00,
      capping NUMERIC(12, 2) NOT NULL DEFAULT 0.00,
      is_locked BOOLEAN NOT NULL DEFAULT FALSE,
      is_risky BOOLEAN NOT NULL DEFAULT FALSE,
      deleted_at TIMESTAMP,
      created_at TIMESTAMP NOT NULL DEFAULT NOW()
    );
    -- ledgers pre-existed before the Ledger Update popup's Info tab was added, so its new
    -- fields are added via ALTER rather than the CREATE TABLE IF NOT EXISTS above.
    ALTER TABLE ledgers ADD COLUMN IF NOT EXISTS retailer_id INTEGER;
    ALTER TABLE ledgers ADD COLUMN IF NOT EXISTS ref_ledger_id INTEGER;
    ALTER TABLE ledgers ADD COLUMN IF NOT EXISTS hp_ledger_id INTEGER;
    ALTER TABLE ledgers ADD COLUMN IF NOT EXISTS address VARCHAR(255) DEFAULT '';
    ALTER TABLE ledgers ADD COLUMN IF NOT EXISTS grantor VARCHAR(255) DEFAULT '';
    ALTER TABLE ledgers ADD COLUMN IF NOT EXISTS dealing VARCHAR(20) DEFAULT 'DAILY';
    ALTER TABLE ledgers ADD COLUMN IF NOT EXISTS rebate NUMERIC(5, 2) NOT NULL DEFAULT 0.00;
    ALTER TABLE ledgers ADD COLUMN IF NOT EXISTS dibba BOOLEAN NOT NULL DEFAULT FALSE;
    ALTER TABLE ledgers ADD COLUMN IF NOT EXISTS d_amt NUMERIC(12, 2) NOT NULL DEFAULT 0.00;
    ALTER TABLE ledgers ADD COLUMN IF NOT EXISTS user_name VARCHAR(50);
    -- Automatic party lock (apps/api ledger-auto-lock.ts): last unlock by hand, last auto lock
    ALTER TABLE ledgers ADD COLUMN IF NOT EXISTS unlocked_at TIMESTAMP;
    ALTER TABLE ledgers ADD COLUMN IF NOT EXISTS auto_locked_at TIMESTAMP;
    ALTER TABLE ledgers ADD COLUMN IF NOT EXISTS vapsi_tpr VARCHAR(50) NOT NULL DEFAULT '10 | NO';
    ALTER TABLE ledgers ADD COLUMN IF NOT EXISTS has_limit BOOLEAN NOT NULL DEFAULT FALSE;
    ALTER TABLE ledgers ADD COLUMN IF NOT EXISTS updated_by VARCHAR(100) NOT NULL DEFAULT 'A100';
    ALTER TABLE ledgers ADD COLUMN IF NOT EXISTS updated_at TIMESTAMP NOT NULL DEFAULT NOW();
    -- Ledger Update popup's Password/Account/Re-Config tabs
    ALTER TABLE ledgers ADD COLUMN IF NOT EXISTS password VARCHAR(100) NOT NULL DEFAULT '123456';
    ALTER TABLE ledgers ADD COLUMN IF NOT EXISTS is_hidden BOOLEAN NOT NULL DEFAULT FALSE;
    -- IPs an inactive staff member signed in from: the site redirects them to Google
    CREATE TABLE IF NOT EXISTS inactive_login_ips (
      id SERIAL PRIMARY KEY,
      ip_address VARCHAR(45) NOT NULL,
      username VARCHAR(60) NOT NULL,
      created_at TIMESTAMP NOT NULL DEFAULT NOW(),
      expires_at TIMESTAMP NOT NULL
    );
    CREATE INDEX IF NOT EXISTS inactive_login_ips_ip_idx ON inactive_login_ips(ip_address);
    -- Account tab "Login Status" (Active / Deactive), separate from is_locked
    ALTER TABLE ledgers ADD COLUMN IF NOT EXISTS login_active BOOLEAN NOT NULL DEFAULT TRUE;
    -- Account tab "Account Status" (Active / Deactive): a Deactive account takes no new slips
    ALTER TABLE ledgers ADD COLUMN IF NOT EXISTS account_active BOOLEAN NOT NULL DEFAULT TRUE;
    ALTER TABLE ledgers ADD COLUMN IF NOT EXISTS master_ledger_config BOOLEAN NOT NULL DEFAULT FALSE;
    ALTER TABLE ledgers ADD COLUMN IF NOT EXISTS is_transaction_allow BOOLEAN NOT NULL DEFAULT TRUE;
    -- One session per account per IP (apps/api session-store.ts): a newer login of the same
    -- account on the same IP revokes the older session
    CREATE TABLE IF NOT EXISTS user_sessions (
      id SERIAL PRIMARY KEY,
      sid VARCHAR(64) NOT NULL UNIQUE,
      user_id INTEGER NOT NULL,
      ip_address VARCHAR(45) NOT NULL,
      created_at TIMESTAMP NOT NULL DEFAULT NOW(),
      revoked_at TIMESTAMP
    );
    CREATE INDEX IF NOT EXISTS user_sessions_user_ip_idx ON user_sessions(user_id, ip_address);
    -- Live ledger "AddedBy": who created the party (null for rows made before this column)
    ALTER TABLE ledgers ADD COLUMN IF NOT EXISTS added_by VARCHAR(100);
    -- Re-Config: Akhar Commission typed on its own (NULL = the same as the Dara commission)
    ALTER TABLE ledgers ADD COLUMN IF NOT EXISTS akhar_commission_rate NUMERIC(5, 2);

    CREATE TABLE IF NOT EXISTS ledger_third_party_links (
      id SERIAL PRIMARY KEY,
      ledger_id INTEGER NOT NULL REFERENCES ledgers(id) ON DELETE CASCADE,
      link_type VARCHAR(10) NOT NULL,
      party_name VARCHAR(100) NOT NULL,
      percent NUMERIC(5, 2) NOT NULL DEFAULT 0.00,
      d_comm NUMERIC(5, 2) NOT NULL DEFAULT 0.00,
      a_comm NUMERIC(5, 2) NOT NULL DEFAULT 0.00,
      created_at TIMESTAMP NOT NULL DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS ledger_tp_links_ledger_idx ON ledger_third_party_links(ledger_id, link_type);

    -- System "HP A/C" account (Hawa Patti's opposite ledger): created once if missing, same
    -- get-or-create rule the app uses — never duplicated, never changed when it exists.
    INSERT INTO ledgers (party_name, group_name)
      SELECT 'HP A/C', 'SYSTEM'
      WHERE NOT EXISTS (SELECT 1 FROM ledgers WHERE UPPER(TRIM(party_name)) = 'HP A/C');

    CREATE TABLE IF NOT EXISTS transactions (
      id SERIAL PRIMARY KEY,
      slip_number VARCHAR(40) NOT NULL UNIQUE,
      shift_id INTEGER NOT NULL REFERENCES shifts(id),
      party_id INTEGER NOT NULL REFERENCES ledgers(id),
      total_amount NUMERIC(14, 2) NOT NULL,
      status VARCHAR(20) NOT NULL DEFAULT 'ACTIVE',
      idempotency_key VARCHAR(64) UNIQUE,
      is_audited BOOLEAN NOT NULL DEFAULT FALSE,
      created_by INTEGER NOT NULL REFERENCES users(id),
      created_at TIMESTAMP NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMP NOT NULL DEFAULT NOW()
    );
    ALTER TABLE transactions ADD COLUMN IF NOT EXISTS rate_str VARCHAR(50) DEFAULT '90/10-9/10';
    ALTER TABLE transactions ADD COLUMN IF NOT EXISTS uj_type VARCHAR(10) DEFAULT 'J';
    ALTER TABLE transactions ADD COLUMN IF NOT EXISTS added_by VARCHAR(50) DEFAULT 'SYSTEM';
    ALTER TABLE transactions ADD COLUMN IF NOT EXISTS updated_by VARCHAR(50) DEFAULT 'SYSTEM';
    ALTER TABLE transactions ADD COLUMN IF NOT EXISTS is_d BOOLEAN DEFAULT TRUE;
    ALTER TABLE transactions ADD COLUMN IF NOT EXISTS audit_status VARCHAR(20) DEFAULT 'NOT-AUDIT';
    -- Live Trans-Audit's Mistake popup: the auditor's "What is Mistake?" text
    ALTER TABLE transactions ADD COLUMN IF NOT EXISTS mistake_remark TEXT;
    -- Set when a slip already marked MISTAKE is edited; drives the red Updated column
    ALTER TABLE transactions ADD COLUMN IF NOT EXISTS mistake_edited BOOLEAN NOT NULL DEFAULT FALSE;
    CREATE INDEX IF NOT EXISTS trans_party_shift_idx ON transactions(shift_id, party_id, status);
    CREATE INDEX IF NOT EXISTS trans_created_idx ON transactions(created_at);

    CREATE TABLE IF NOT EXISTS transaction_entries (
      id SERIAL PRIMARY KEY,
      transaction_id INTEGER NOT NULL REFERENCES transactions(id) ON DELETE CASCADE,
      entry_type VARCHAR(20) NOT NULL,
      number_value VARCHAR(4) NOT NULL,
      amount NUMERIC(12, 2) NOT NULL,
      rate NUMERIC(8, 2) NOT NULL,
      calculated_payout NUMERIC(14, 2) NOT NULL DEFAULT 0.00,
      created_at TIMESTAMP NOT NULL DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS entry_trans_num_idx ON transaction_entries(transaction_id, number_value);
    CREATE INDEX IF NOT EXISTS entry_number_val_idx ON transaction_entries(number_value);
    -- "dddd" / "ddd" saved as DARA were Andar / Bahar haruf: retype them with the party's Akhar rate
    UPDATE transaction_entries e
      SET entry_type = CASE WHEN length(trim(e.number_value)) = 4 THEN 'HARUF_ANDAR' ELSE 'HARUF_BAHAR' END,
          rate = l.akhar_rate,
          calculated_payout = e.amount * l.akhar_rate
      FROM transactions t JOIN ledgers l ON l.id = t.party_id
      WHERE e.transaction_id = t.id AND e.entry_type = 'DARA'
        AND length(trim(e.number_value)) IN (3, 4)
        AND trim(e.number_value) = repeat(substr(trim(e.number_value), 1, 1), length(trim(e.number_value)))
        AND substr(trim(e.number_value), 1, 1) BETWEEN '0' AND '9';
    -- Haruf entries are one digit ("111" / "5555" / "A5" saved earlier -> "1" / "5" / "5")
    UPDATE transaction_entries SET number_value = substring(trim(number_value) from '([0-9])$')
      WHERE entry_type IN ('HARUF_ANDAR', 'HARUF_BAHAR') AND length(trim(number_value)) > 1
        AND trim(number_value) ~ '[0-9]$';

    CREATE TABLE IF NOT EXISTS duplicate_reviews (
      id SERIAL PRIMARY KEY,
      original_transaction_id INTEGER NOT NULL REFERENCES transactions(id),
      duplicate_transaction_id INTEGER NOT NULL REFERENCES transactions(id),
      similarity_score NUMERIC(5, 2) NOT NULL,
      status VARCHAR(20) NOT NULL DEFAULT 'PENDING',
      reviewed_by INTEGER REFERENCES users(id),
      reviewed_at TIMESTAMP,
      created_at TIMESTAMP NOT NULL DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS declarations (
      id SERIAL PRIMARY KEY,
      shift_id INTEGER NOT NULL REFERENCES shifts(id),
      winning_number VARCHAR(10) NOT NULL,
      total_collected NUMERIC(14, 2) NOT NULL DEFAULT 0.00,
      total_payout NUMERIC(14, 2) NOT NULL DEFAULT 0.00,
      net_profit_loss NUMERIC(14, 2) NOT NULL DEFAULT 0.00,
      declared_by INTEGER NOT NULL REFERENCES users(id),
      declared_at TIMESTAMP NOT NULL DEFAULT NOW(),
      is_reversed BOOLEAN NOT NULL DEFAULT FALSE,
      reversed_by INTEGER REFERENCES users(id),
      reversed_at TIMESTAMP
    );

    -- Dashboard Declare Needed → ReDeclare popup: per-party Sale / P&L a declaration was made on
    CREATE TABLE IF NOT EXISTS declaration_snapshots (
      id SERIAL PRIMARY KEY,
      declaration_id INTEGER NOT NULL REFERENCES declarations(id) ON DELETE CASCADE,
      shift_id INTEGER NOT NULL REFERENCES shifts(id),
      cycle_date VARCHAR(10) NOT NULL,
      total_sale NUMERIC(14, 2) NOT NULL DEFAULT 0.00,
      total_pl NUMERIC(14, 2) NOT NULL DEFAULT 0.00,
      redeclare_count INTEGER NOT NULL DEFAULT 0,
      snapshot_at TIMESTAMP NOT NULL DEFAULT NOW(),
      created_at TIMESTAMP NOT NULL DEFAULT NOW()
    );
    CREATE UNIQUE INDEX IF NOT EXISTS declaration_snapshots_declaration_idx ON declaration_snapshots(declaration_id);
    CREATE INDEX IF NOT EXISTS declaration_snapshots_shift_cycle_idx ON declaration_snapshots(shift_id, cycle_date);

    CREATE TABLE IF NOT EXISTS declaration_party_snapshots (
      id SERIAL PRIMARY KEY,
      snapshot_id INTEGER NOT NULL REFERENCES declaration_snapshots(id) ON DELETE CASCADE,
      party_id INTEGER NOT NULL REFERENCES ledgers(id),
      party_name VARCHAR(100) NOT NULL,
      sale NUMERIC(14, 2) NOT NULL DEFAULT 0.00,
      pl NUMERIC(14, 2) NOT NULL DEFAULT 0.00
    );
    CREATE INDEX IF NOT EXISTS declaration_party_snapshots_snapshot_idx ON declaration_party_snapshots(snapshot_id);

    CREATE TABLE IF NOT EXISTS vouchers (
      id SERIAL PRIMARY KEY,
      voucher_number VARCHAR(40) NOT NULL UNIQUE,
      voucher_type VARCHAR(30) NOT NULL,
      shift_id INTEGER REFERENCES shifts(id),
      total_amount NUMERIC(14, 2) NOT NULL,
      narration TEXT,
      created_by INTEGER NOT NULL REFERENCES users(id),
      created_at TIMESTAMP NOT NULL DEFAULT NOW()
    );
    -- vouchers pre-existed before audit-status/manual-voucher support was added, so new
    -- columns are added via ALTER rather than the CREATE TABLE IF NOT EXISTS above.
    ALTER TABLE vouchers ADD COLUMN IF NOT EXISTS audit_status VARCHAR(20) NOT NULL DEFAULT 'FOR_AUDIT';
    ALTER TABLE vouchers ADD COLUMN IF NOT EXISTS updated_by VARCHAR(50) DEFAULT 'SYSTEM';
    ALTER TABLE vouchers ADD COLUMN IF NOT EXISTS updated_at TIMESTAMP NOT NULL DEFAULT NOW();

    CREATE TABLE IF NOT EXISTS voucher_entries (
      id SERIAL PRIMARY KEY,
      voucher_id INTEGER NOT NULL REFERENCES vouchers(id) ON DELETE CASCADE,
      ledger_id INTEGER NOT NULL REFERENCES ledgers(id),
      entry_side VARCHAR(2) NOT NULL,
      amount NUMERIC(14, 2) NOT NULL,
      created_at TIMESTAMP NOT NULL DEFAULT NOW()
    );

    -- Kist Voucher: a party's credit recovered in DAILY/WEEKLY/MONTHLY installments
    CREATE TABLE IF NOT EXISTS kist_plans (
      id SERIAL PRIMARY KEY,
      party_ledger_id INTEGER NOT NULL REFERENCES ledgers(id),
      credit_amount NUMERIC(14, 2) NOT NULL,
      one_kist_amount NUMERIC(14, 2) NOT NULL,
      kist_type VARCHAR(10) NOT NULL,
      start_date VARCHAR(10) NOT NULL,
      remark TEXT,
      created_by INTEGER NOT NULL REFERENCES users(id),
      updated_by VARCHAR(50) DEFAULT 'SYSTEM',
      created_at TIMESTAMP NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMP NOT NULL DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS kist_schedule (
      id SERIAL PRIMARY KEY,
      plan_id INTEGER NOT NULL REFERENCES kist_plans(id) ON DELETE CASCADE,
      party_ledger_id INTEGER NOT NULL REFERENCES ledgers(id),
      kist_no INTEGER NOT NULL,
      kist_date VARCHAR(10) NOT NULL,
      amount NUMERIC(14, 2) NOT NULL,
      status VARCHAR(10) NOT NULL DEFAULT 'PENDING',
      voucher_id INTEGER REFERENCES vouchers(id) ON DELETE SET NULL,
      created_at TIMESTAMP NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMP NOT NULL DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS kist_schedule_party_idx ON kist_schedule(party_ledger_id, kist_date);
    CREATE INDEX IF NOT EXISTS kist_schedule_due_idx ON kist_schedule(status, kist_date);

    -- Manual voucher pages' bottom Active / Deleted switch: a deleted voucher is still removed
    -- from vouchers/voucher_entries exactly as before (so every report/balance is unchanged);
    -- a snapshot of it is kept here only so the "Deleted" view can list it.
    CREATE TABLE IF NOT EXISTS voucher_deletion_log (
      id SERIAL PRIMARY KEY,
      voucher_id INTEGER NOT NULL,
      voucher_type VARCHAR(30) NOT NULL,
      voucher_date DATE,
      snapshot JSONB NOT NULL,
      deleted_by VARCHAR(100),
      deleted_at TIMESTAMP NOT NULL DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS voucher_deletion_log_type_date_idx ON voucher_deletion_log(voucher_type, voucher_date);

    -- HawaPatti Rpt: each processed Hawa Patti line's Party / Base-Amt / HP-% (the voucher only
    -- carries the HP-Amt). One row per HAWA_PATTI voucher made by Auto Hawa Patti → Process.
    CREATE TABLE IF NOT EXISTS hawa_patti_lines (
      id SERIAL PRIMARY KEY,
      voucher_id INTEGER NOT NULL,
      month INTEGER NOT NULL,
      year INTEGER NOT NULL,
      party_id INTEGER,
      party_name VARCHAR(150),
      hp_party_id INTEGER,
      base_amt NUMERIC(14, 2),
      hp_pct NUMERIC(6, 2),
      hp_amt NUMERIC(14, 2),
      added_by VARCHAR(100),
      added_at TIMESTAMP NOT NULL DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS hawa_patti_lines_voucher_idx ON hawa_patti_lines(voucher_id);
    CREATE INDEX IF NOT EXISTS hawa_patti_lines_month_idx ON hawa_patti_lines(year, month);

    -- Report indexes (Trail Balance / OutStanding / Admin Cash / Cash Report / HVS / Hawa Patti /
    -- Vapsi): voucher_entries by ledger and voucher, vouchers by type + date, slips by party + date
    -- Productivity Report: when the operator started the slip (created_at = when it was saved)
    ALTER TABLE transactions ADD COLUMN IF NOT EXISTS started_at TIMESTAMP;
    CREATE INDEX IF NOT EXISTS trans_created_by_date_idx ON transactions(created_by, created_at);
    CREATE INDEX IF NOT EXISTS audit_action_date_idx ON audit_logs(action, created_at);

    -- System-wide settings (key -> JSON): e.g. which pages highlight the declared result
    CREATE TABLE IF NOT EXISTS app_settings (
      key VARCHAR(100) PRIMARY KEY,
      value JSONB NOT NULL,
      updated_by VARCHAR(100),
      updated_at TIMESTAMP NOT NULL DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS voucher_entries_ledger_idx ON voucher_entries(ledger_id, voucher_id);
    CREATE INDEX IF NOT EXISTS voucher_entries_voucher_idx ON voucher_entries(voucher_id);
    CREATE INDEX IF NOT EXISTS vouchers_type_date_idx ON vouchers(voucher_type, created_at);
    CREATE INDEX IF NOT EXISTS trans_party_date_idx ON transactions(party_id, created_at);
    CREATE INDEX IF NOT EXISTS trans_entries_tx_type_idx ON transaction_entries(transaction_id, entry_type);
    CREATE INDEX IF NOT EXISTS shift_cycles_shift_date_status_idx ON shift_cycles(shift_id, cycle_date, status);

    -- Vapsi Report: each processed Vapsi line's Party / Base-Amt / Vapsi-% (the voucher only
    -- carries the amount). One row per VAPSI voucher made by Auto Vapsi / Vapsi Voucher → Process.
    CREATE TABLE IF NOT EXISTS vapsi_lines (
      id SERIAL PRIMARY KEY,
      voucher_id INTEGER NOT NULL,
      month INTEGER NOT NULL,
      year INTEGER NOT NULL,
      party_id INTEGER,
      party_name VARCHAR(150),
      ledger_id INTEGER,
      base_amt NUMERIC(14, 2),
      vapsi_pct NUMERIC(6, 2),
      vapsi_amt NUMERIC(14, 2),
      added_by VARCHAR(100),
      added_at TIMESTAMP NOT NULL DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS vapsi_lines_voucher_idx ON vapsi_lines(voucher_id);
    CREATE INDEX IF NOT EXISTS vapsi_lines_month_idx ON vapsi_lines(year, month);

    CREATE TABLE IF NOT EXISTS staff (
      id SERIAL PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id),
      full_name VARCHAR(100) NOT NULL,
      mobile VARCHAR(20),
      designation VARCHAR(50) NOT NULL,
      monthly_salary NUMERIC(10, 2) NOT NULL DEFAULT 0.00,
      is_working_live BOOLEAN NOT NULL DEFAULT FALSE,
      assigned_station VARCHAR(50),
      created_at TIMESTAMP NOT NULL DEFAULT NOW()
    );
    ALTER TABLE staff ADD COLUMN IF NOT EXISTS role VARCHAR(50) DEFAULT 'TALLY OPERATOR';
    ALTER TABLE staff ADD COLUMN IF NOT EXISTS username VARCHAR(50) DEFAULT 'NONE';
    ALTER TABLE staff ADD COLUMN IF NOT EXISTS password VARCHAR(100) DEFAULT '123456';
    ALTER TABLE staff ADD COLUMN IF NOT EXISTS w_mode VARCHAR(50) DEFAULT 'NONE';
    ALTER TABLE staff ADD COLUMN IF NOT EXISTS address VARCHAR(255) DEFAULT '';
    ALTER TABLE staff ADD COLUMN IF NOT EXISTS agent VARCHAR(100) DEFAULT '';
    ALTER TABLE staff ADD COLUMN IF NOT EXISTS is_active BOOLEAN NOT NULL DEFAULT TRUE;
    ALTER TABLE staff ADD COLUMN IF NOT EXISTS updated_by VARCHAR(50) DEFAULT 'A100';
    ALTER TABLE staff ADD COLUMN IF NOT EXISTS updated_at TIMESTAMP NOT NULL DEFAULT NOW();
    ALTER TABLE staff ADD COLUMN IF NOT EXISTS salary_structure JSONB DEFAULT '{"earnings":[],"deductions":[]}'::jsonb;
    -- Staff Salary/Assets: Salary / Assets status set by double-click (NULL = follow the data)
    ALTER TABLE staff ADD COLUMN IF NOT EXISTS salary_flag BOOLEAN;
    ALTER TABLE staff ADD COLUMN IF NOT EXISTS assets_flag BOOLEAN;

    CREATE TABLE IF NOT EXISTS staff_assets (
      id SERIAL PRIMARY KEY,
      staff_id INTEGER NOT NULL REFERENCES staff(id),
      asset_name VARCHAR(100) NOT NULL,
      serial_number VARCHAR(100),
      assigned_date TIMESTAMP NOT NULL DEFAULT NOW(),
      return_date TIMESTAMP,
      notes TEXT
    );
    ALTER TABLE staff_assets ADD COLUMN IF NOT EXISTS amount NUMERIC(12, 2) NOT NULL DEFAULT 0.00;
    ALTER TABLE staff_assets ADD COLUMN IF NOT EXISTS type VARCHAR(20) NOT NULL DEFAULT 'Issue';
    ALTER TABLE staff_assets ADD COLUMN IF NOT EXISTS brand VARCHAR(100) NOT NULL DEFAULT '';
    ALTER TABLE staff_assets ADD COLUMN IF NOT EXISTS remark VARCHAR(255) NOT NULL DEFAULT '';
    ALTER TABLE staff_assets ADD COLUMN IF NOT EXISTS updated_by VARCHAR(50) NOT NULL DEFAULT 'A100';
    ALTER TABLE staff_assets ADD COLUMN IF NOT EXISTS created_at TIMESTAMP NOT NULL DEFAULT NOW();

    CREATE TABLE IF NOT EXISTS audit_logs (
      id SERIAL PRIMARY KEY,
      actor_id INTEGER NOT NULL REFERENCES users(id),
      action VARCHAR(50) NOT NULL,
      entity_type VARCHAR(50) NOT NULL,
      entity_id VARCHAR(50) NOT NULL,
      before_data JSONB,
      after_data JSONB,
      ip_address VARCHAR(45),
      created_at TIMESTAMP NOT NULL DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS audit_entity_idx ON audit_logs(entity_type, entity_id);
    CREATE INDEX IF NOT EXISTS audit_actor_idx ON audit_logs(actor_id);
    CREATE INDEX IF NOT EXISTS audit_created_idx ON audit_logs(created_at);

    CREATE TABLE IF NOT EXISTS role_messages (
      id SERIAL PRIMARY KEY,
      role_id INTEGER NOT NULL UNIQUE REFERENCES roles(id),
      message TEXT NOT NULL DEFAULT '',
      flash_message TEXT NOT NULL DEFAULT '',
      updated_by VARCHAR(50) NOT NULL DEFAULT 'A100',
      updated_at TIMESTAMP NOT NULL DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS staff_leaves (
      id SERIAL PRIMARY KEY,
      staff_id INTEGER NOT NULL REFERENCES staff(id),
      leave_from VARCHAR(10) NOT NULL,
      leave_to VARCHAR(10) NOT NULL,
      l_type VARCHAR(20) NOT NULL DEFAULT 'ABSENT',
      remark VARCHAR(255) DEFAULT '',
      updated_by VARCHAR(50) NOT NULL DEFAULT 'A100',
      updated_at TIMESTAMP NOT NULL DEFAULT NOW(),
      created_at TIMESTAMP NOT NULL DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS staff_attendance (
      id SERIAL PRIMARY KEY,
      staff_id INTEGER NOT NULL REFERENCES staff(id),
      month VARCHAR(7) NOT NULL,
      t_days INTEGER NOT NULL DEFAULT 0,
      present INTEGER NOT NULL DEFAULT 0,
      pay_leave INTEGER NOT NULL DEFAULT 0,
      t_count NUMERIC(14, 2) NOT NULL DEFAULT 0.00,
      updated_by VARCHAR(50) NOT NULL DEFAULT 'A100',
      updated_at TIMESTAMP NOT NULL DEFAULT NOW(),
      CONSTRAINT unique_staff_attendance_month UNIQUE(staff_id, month)
    );

    CREATE TABLE IF NOT EXISTS salary_register (
      id SERIAL PRIMARY KEY,
      staff_id INTEGER NOT NULL REFERENCES staff(id),
      month VARCHAR(7) NOT NULL,
      monthly_salary NUMERIC(12, 2) NOT NULL DEFAULT 0.00,
      present_days INTEGER NOT NULL DEFAULT 0,
      pay_leave_days INTEGER NOT NULL DEFAULT 0,
      t_days INTEGER NOT NULL DEFAULT 0,
      net_salary NUMERIC(12, 2) NOT NULL DEFAULT 0.00,
      status VARCHAR(20) NOT NULL DEFAULT 'PENDING',
      paid_at TIMESTAMP,
      updated_by VARCHAR(50) NOT NULL DEFAULT 'A100',
      created_at TIMESTAMP NOT NULL DEFAULT NOW(),
      CONSTRAINT unique_staff_salary_month UNIQUE(staff_id, month)
    );

    -- Chat app (apps/android-chat-app). Same DDL as apps/api/src/modules/chat/chat.db.ts, which
    -- also creates these on first use. Users are the ledgers; ledgers gains three chat_* columns.
    ALTER TABLE ledgers ADD COLUMN IF NOT EXISTS chat_password_hash VARCHAR(255);
    ALTER TABLE ledgers ADD COLUMN IF NOT EXISTS chat_enabled BOOLEAN NOT NULL DEFAULT TRUE;
    ALTER TABLE ledgers ADD COLUMN IF NOT EXISTS chat_must_change_password BOOLEAN NOT NULL DEFAULT FALSE;
    CREATE TABLE IF NOT EXISTS chat_sessions (
      id SERIAL PRIMARY KEY,
      sid VARCHAR(64) NOT NULL UNIQUE,
      ledger_id INTEGER NOT NULL,
      refresh_hash VARCHAR(128) NOT NULL,
      device VARCHAR(150),
      ip_address VARCHAR(45),
      push_token VARCHAR(255),
      created_at TIMESTAMP NOT NULL DEFAULT NOW(),
      last_seen_at TIMESTAMP NOT NULL DEFAULT NOW(),
      expires_at TIMESTAMP NOT NULL,
      revoked_at TIMESTAMP,
      revoke_reason VARCHAR(30)
    );
    CREATE INDEX IF NOT EXISTS chat_sessions_ledger_idx ON chat_sessions(ledger_id, revoked_at);
    CREATE TABLE IF NOT EXISTS chat_entry_batches (
      id SERIAL PRIMARY KEY,
      batch_uid VARCHAR(64) NOT NULL UNIQUE,
      ledger_id INTEGER NOT NULL,
      shift_id INTEGER NOT NULL,
      business_date VARCHAR(10) NOT NULL,
      total_amount NUMERIC(12, 2) NOT NULL DEFAULT 0,
      entry_count INTEGER NOT NULL DEFAULT 0,
      status VARCHAR(12) NOT NULL DEFAULT 'PENDING',
      note VARCHAR(255),
      reject_reason VARCHAR(255),
      last_error VARCHAR(255),
      transaction_id INTEGER,
      action_by VARCHAR(100),
      action_at TIMESTAMP,
      created_at TIMESTAMP NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMP NOT NULL DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS chat_entry_batches_date_idx ON chat_entry_batches(business_date, shift_id, status);
    CREATE INDEX IF NOT EXISTS chat_entry_batches_ledger_idx ON chat_entry_batches(ledger_id, created_at);
  ALTER TABLE chat_entry_batches ADD COLUMN IF NOT EXISTS edit_count INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE chat_entry_batches ADD COLUMN IF NOT EXISTS edited_at TIMESTAMP;

  -- Result message sent after a declare: one row per user, shift, date and result number, so the
  -- same result is never sent to a user twice (a corrected result after UnDeclare is a new row)
  CREATE TABLE IF NOT EXISTS chat_result_notices (
    id SERIAL PRIMARY KEY,
    ledger_id INTEGER NOT NULL,
    shift_id INTEGER NOT NULL,
    cycle_date VARCHAR(10) NOT NULL,
    winning_number VARCHAR(4) NOT NULL,
    amount NUMERIC(14, 2) NOT NULL DEFAULT 0,
    message_id INTEGER,
    created_at TIMESTAMP NOT NULL DEFAULT NOW(),
    UNIQUE (ledger_id, shift_id, cycle_date, winning_number)
  );
    CREATE TABLE IF NOT EXISTS chat_entries (
      id SERIAL PRIMARY KEY,
      batch_id INTEGER NOT NULL REFERENCES chat_entry_batches(id) ON DELETE CASCADE,
      entry_type VARCHAR(20) NOT NULL,
      number_value VARCHAR(10) NOT NULL,
      amount NUMERIC(12, 2) NOT NULL
    );
    CREATE INDEX IF NOT EXISTS chat_entries_batch_idx ON chat_entries(batch_id);
    CREATE TABLE IF NOT EXISTS chat_messages (
      id SERIAL PRIMARY KEY,
      ledger_id INTEGER NOT NULL,
      sender VARCHAR(10) NOT NULL,
      sender_name VARCHAR(100) NOT NULL,
      body TEXT NOT NULL,
      created_at TIMESTAMP NOT NULL DEFAULT NOW(),
      read_at TIMESTAMP
    );
    CREATE INDEX IF NOT EXISTS chat_messages_ledger_idx ON chat_messages(ledger_id, created_at);
    -- user's edit / delete of its own message before an admin reads it (soft delete, first text kept)
    ALTER TABLE chat_messages ADD COLUMN IF NOT EXISTS edited_at TIMESTAMP;
    ALTER TABLE chat_messages ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMP;
    ALTER TABLE chat_messages ADD COLUMN IF NOT EXISTS original_body TEXT;
    -- reply: the message this one answers
    ALTER TABLE chat_messages ADD COLUMN IF NOT EXISTS reply_to_id INTEGER;
    -- voice message (audio file on the API server's disk)
    ALTER TABLE chat_messages ADD COLUMN IF NOT EXISTS kind VARCHAR(10) NOT NULL DEFAULT 'text';
    ALTER TABLE chat_messages ADD COLUMN IF NOT EXISTS media_path VARCHAR(255);
    ALTER TABLE chat_messages ADD COLUMN IF NOT EXISTS media_mime VARCHAR(50);
    ALTER TABLE chat_messages ADD COLUMN IF NOT EXISTS media_size INTEGER;
    ALTER TABLE chat_messages ADD COLUMN IF NOT EXISTS duration_ms INTEGER;
    ALTER TABLE chat_messages ADD COLUMN IF NOT EXISTS media_width INTEGER;
    ALTER TABLE chat_messages ADD COLUMN IF NOT EXISTS media_height INTEGER;
    -- Notification settings of a chat user (Profile → Notifications). No row = all defaults (on).
    CREATE TABLE IF NOT EXISTS chat_notification_settings (
      ledger_id INTEGER PRIMARY KEY,
      enabled BOOLEAN NOT NULL DEFAULT TRUE,
      mobile_push BOOLEAN NOT NULL DEFAULT TRUE,
      desktop BOOLEAN NOT NULL DEFAULT FALSE,
      messages BOOLEAN NOT NULL DEFAULT TRUE,
      entries BOOLEAN NOT NULL DEFAULT TRUE,
      results BOOLEAN NOT NULL DEFAULT TRUE,
      sound BOOLEAN NOT NULL DEFAULT TRUE,
      preview BOOLEAN NOT NULL DEFAULT TRUE,
      mute_admin BOOLEAN NOT NULL DEFAULT FALSE,
      mute_result BOOLEAN NOT NULL DEFAULT FALSE,
      dnd_enabled BOOLEAN NOT NULL DEFAULT FALSE,
      dnd_from VARCHAR(5) NOT NULL DEFAULT '23:00',
      dnd_to VARCHAR(5) NOT NULL DEFAULT '08:00',
      updated_at TIMESTAMP NOT NULL DEFAULT NOW()
    );
    -- WhatsApp group inbox (Admin Reports → WhatsApp Groups, apps/api/src/modules/whatsapp).
    -- whatsapp.db.ts also creates these on first use.
    -- One row (id = 1): the linked number's state, shared by every API process. Only the process
    -- holding the lease (owner / lease_until) runs the WhatsApp connection.
    CREATE TABLE IF NOT EXISTS wa_state (
      id INTEGER PRIMARY KEY,
      status VARCHAR(20) NOT NULL DEFAULT 'IDLE',
      qr TEXT,
      phone VARCHAR(30),
      display_name VARCHAR(150),
      last_error TEXT,
      owner VARCHAR(120),
      lease_until TIMESTAMPTZ,
      connect_requested BOOLEAN NOT NULL DEFAULT FALSE,
      logout_requested BOOLEAN NOT NULL DEFAULT FALSE,
      auto_reply_enabled BOOLEAN NOT NULL DEFAULT FALSE,
      auto_reply_text VARCHAR(500) NOT NULL DEFAULT '✅ Received',
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    INSERT INTO wa_state (id) VALUES (1) ON CONFLICT (id) DO NOTHING;

    -- The linked device's login keys (Baileys auth state). Deleting the rows = logged out.
    CREATE TABLE IF NOT EXISTS wa_auth (
      id VARCHAR(255) PRIMARY KEY,
      value TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS wa_groups (
      jid VARCHAR(100) PRIMARY KEY,
      subject VARCHAR(255) NOT NULL DEFAULT '',
      participants INTEGER NOT NULL DEFAULT 0,
      -- off: the group is hidden from the inbox and gets no automatic reply
      enabled BOOLEAN NOT NULL DEFAULT TRUE,
      -- the number is no longer a member (left / removed)
      left_group BOOLEAN NOT NULL DEFAULT FALSE,
      last_message_at TIMESTAMPTZ,
      last_message_preview VARCHAR(200),
      unread_count INTEGER NOT NULL DEFAULT 0,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    -- Group messages, received and sent. A reply written in the CRM is first saved as QUEUED and
    -- sent by the connection's owner process (one at a time, a little apart).
    CREATE TABLE IF NOT EXISTS wa_messages (
      id SERIAL PRIMARY KEY,
      wa_message_id VARCHAR(128),
      group_jid VARCHAR(100) NOT NULL,
      sender_jid VARCHAR(100),
      sender_name VARCHAR(150),
      from_me BOOLEAN NOT NULL DEFAULT FALSE,
      kind VARCHAR(20) NOT NULL DEFAULT 'text',
      body TEXT NOT NULL DEFAULT '',
      quoted_wa_id VARCHAR(128),
      quoted_body TEXT,
      -- RECEIVED, QUEUED, SENDING, SENT, FAILED
      status VARCHAR(10) NOT NULL DEFAULT 'RECEIVED',
      error TEXT,
      auto_reply BOOLEAN NOT NULL DEFAULT FALSE,
      sent_by_user_id INTEGER,
      sent_by_name VARCHAR(150),
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE UNIQUE INDEX IF NOT EXISTS wa_messages_wa_id_uq ON wa_messages(group_jid, wa_message_id) WHERE wa_message_id IS NOT NULL;
    CREATE INDEX IF NOT EXISTS wa_messages_group_idx ON wa_messages(group_jid, id);
    CREATE INDEX IF NOT EXISTS wa_messages_queue_idx ON wa_messages(status, id) WHERE status IN ('QUEUED', 'SENDING');
    -- 1-on-1 chats (a person, not a group) are kept in wa_groups too; only while personal_enabled is on
    ALTER TABLE wa_groups ADD COLUMN IF NOT EXISTS is_group BOOLEAN NOT NULL DEFAULT TRUE;
    ALTER TABLE wa_state ADD COLUMN IF NOT EXISTS personal_enabled BOOLEAN NOT NULL DEFAULT FALSE;
    -- Profile photo (WhatsApp's link to the small picture; NULL = none / hidden), asked again daily
    ALTER TABLE wa_groups ADD COLUMN IF NOT EXISTS avatar_url TEXT;
    ALTER TABLE wa_groups ADD COLUMN IF NOT EXISTS avatar_checked_at TIMESTAMPTZ;
    -- Shift entries from group messages (whatsapp.entries.ts): a message like "DELHI BAZAAR / 2=10"
    -- becomes a PENDING entry (chat_entry_batches, batch_uid 'WA-M<message id>') for Admin approval
    ALTER TABLE wa_state ADD COLUMN IF NOT EXISTS entries_enabled BOOLEAN NOT NULL DEFAULT TRUE;
    -- the CRM's own group replies, edited on WhatsApp Groups → Settings → Auto Reply
    ALTER TABLE wa_state ADD COLUMN IF NOT EXISTS reply_templates JSONB NOT NULL DEFAULT '{}'::jsonb;
    ALTER TABLE wa_messages ADD COLUMN IF NOT EXISTS entry_batch_id INTEGER;
    -- PENDING (an entry was made; its live status is the batch's), ERROR (no entry; entry_note says why),
    -- DUPLICATE (same numbers and amounts as an entry already sent; no new entry) or UNREGISTERED
    -- (the number is not a party's: waiting on WhatsApp → New Users)
    ALTER TABLE wa_messages ADD COLUMN IF NOT EXISTS entry_status VARCHAR(12);
    ALTER TABLE wa_messages ADD COLUMN IF NOT EXISTS entry_note TEXT;
    CREATE INDEX IF NOT EXISTS wa_messages_entry_batch_idx ON wa_messages(entry_batch_id) WHERE entry_batch_id IS NOT NULL;
    -- WhatsApp → Duplicate Entries: a message with the same numbers and amounts as the party's entry
    -- already sent (same shift and day). One row per message (message_id is unique, so a resent
    -- message adds nothing); entries = its numbers as JSON. status: DUPLICATE (new) → CONFIRMED (an
    -- admin checked it) or CONVERTED (an admin sent it for approval as a new entry: converted_batch_id)
    CREATE TABLE IF NOT EXISTS wa_duplicate_entries (
      id SERIAL PRIMARY KEY,
      message_id INTEGER NOT NULL UNIQUE,
      ledger_id INTEGER NOT NULL,
      shift_id INTEGER NOT NULL,
      business_date VARCHAR(10) NOT NULL,
      original_batch_id INTEGER NOT NULL,
      entries JSONB NOT NULL DEFAULT '[]'::jsonb,
      total_amount NUMERIC(12, 2) NOT NULL DEFAULT 0,
      entry_count INTEGER NOT NULL DEFAULT 0,
      status VARCHAR(12) NOT NULL DEFAULT 'DUPLICATE',
      converted_batch_id INTEGER,
      reviewed_by VARCHAR(100),
      reviewed_at TIMESTAMPTZ,
      review_note VARCHAR(255),
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS wa_duplicate_entries_date_idx ON wa_duplicate_entries(business_date, status);
    -- WhatsApp → New Users: numbers that sent a shift entry but are not a party's mobile. One row per
    -- number (phone10 = its last 10 digits). status: NEW → LINKED (an admin linked it to its party:
    -- ledger_id; its waiting entries were then made) or IGNORED. A LINKED number is found before the
    -- Ledger mobiles for its next messages.
    CREATE TABLE IF NOT EXISTS wa_new_users (
      id SERIAL PRIMARY KEY,
      phone VARCHAR(20) NOT NULL,
      phone10 VARCHAR(10) NOT NULL UNIQUE,
      sender_jid VARCHAR(128),
      whatsapp_name VARCHAR(150),
      last_group_jid VARCHAR(128),
      message_count INTEGER NOT NULL DEFAULT 0,
      status VARCHAR(10) NOT NULL DEFAULT 'NEW',
      ledger_id INTEGER,
      resolved_by VARCHAR(100),
      resolved_at TIMESTAMPTZ,
      note VARCHAR(255),
      first_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      last_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    -- Their entry messages, waiting for the number to be linked (one per message). status: WAITING →
    -- ADDED (batch_id: pending approval on Chat Numbers), DUPLICATE, FAILED (error) or IGNORED.
    -- open_at_message: the shift was open (Data Entry Operator timing) when the message was sent.
    CREATE TABLE IF NOT EXISTS wa_unregistered_entries (
      id SERIAL PRIMARY KEY,
      message_id INTEGER NOT NULL UNIQUE,
      new_user_id INTEGER NOT NULL,
      shift_id INTEGER NOT NULL,
      business_date VARCHAR(10) NOT NULL,
      entries JSONB NOT NULL DEFAULT '[]'::jsonb,
      total_amount NUMERIC(12, 2) NOT NULL DEFAULT 0,
      entry_count INTEGER NOT NULL DEFAULT 0,
      open_at_message BOOLEAN NOT NULL DEFAULT TRUE,
      closed_reason VARCHAR(255),
      status VARCHAR(10) NOT NULL DEFAULT 'WAITING',
      batch_id INTEGER,
      error VARCHAR(255),
      processed_at TIMESTAMPTZ,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS wa_unregistered_entries_user_idx ON wa_unregistered_entries(new_user_id, id);
  `;

  await sql.unsafe(ddl);

  console.log('--- Migrations Completed Successfully! ---');
  await sql.end();
}

if (process.argv[1]?.includes('migrate')) {
  runMigrations().catch((err) => {
    console.error('Migration Error:', err);
    process.exit(1);
  });
}
