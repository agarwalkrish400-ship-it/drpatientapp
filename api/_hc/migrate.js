import { ROLE_PERMISSIONS } from './auth.js';

let _migrated = false;

export async function runHcMigrations(sql, { force = false } = {}) {
  if (_migrated && !force) return;

  try {
    await sql`CREATE EXTENSION IF NOT EXISTS "pgcrypto"`;
  } catch {
    // PG13+ (including Neon & PGlite) includes gen_random_uuid() natively in core
  }

  // 1. Organisations
  await sql`
    CREATE TABLE IF NOT EXISTS organisations (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      name TEXT NOT NULL,
      slug TEXT UNIQUE NOT NULL,
      subscription_plan TEXT NOT NULL DEFAULT 'starter',
      subscription_status TEXT NOT NULL DEFAULT 'active',
      billing_email TEXT,
      owner_user_id UUID,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      deleted_at TIMESTAMPTZ
    )
  `;

  // 2. Clinics
  await sql`
    CREATE TABLE IF NOT EXISTS clinics (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      organisation_id UUID REFERENCES organisations(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      slug TEXT UNIQUE NOT NULL,
      clinic_type TEXT NOT NULL DEFAULT 'multi_doctor',
      phone TEXT,
      email TEXT,
      whatsapp_number TEXT,
      address TEXT,
      city TEXT DEFAULT 'Mumbai',
      state TEXT DEFAULT 'Maharashtra',
      pincode TEXT,
      gst_number TEXT,
      registration_number TEXT,
      status TEXT NOT NULL DEFAULT 'active',
      verified BOOLEAN NOT NULL DEFAULT TRUE,
      settings_json JSONB NOT NULL DEFAULT '{}'::jsonb,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      deleted_at TIMESTAMPTZ
    )
  `;

  // 3. Clinic Branches
  await sql`
    CREATE TABLE IF NOT EXISTS clinic_branches (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      clinic_id UUID NOT NULL REFERENCES clinics(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      code TEXT NOT NULL,
      address TEXT,
      city TEXT DEFAULT 'Mumbai',
      phone TEXT,
      is_primary BOOLEAN NOT NULL DEFAULT FALSE,
      status TEXT NOT NULL DEFAULT 'active',
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `;

  // 4. Platform Users (hc_users — separate from Paymint's users table)
  await sql`
    CREATE TABLE IF NOT EXISTS hc_users (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      email TEXT UNIQUE NOT NULL,
      phone TEXT,
      password_hash TEXT,
      full_name TEXT NOT NULL,
      role TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'active',
      verified BOOLEAN NOT NULL DEFAULT TRUE,
      mfa_enabled BOOLEAN NOT NULL DEFAULT FALSE,
      mfa_secret TEXT,
      invite_token TEXT,
      invite_expires_at TIMESTAMPTZ,
      reset_token TEXT,
      reset_expires_at TIMESTAMPTZ,
      last_login_at TIMESTAMPTZ,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      deleted_at TIMESTAMPTZ
    )
  `;

  // 5. Roles & Permissions
  await sql`
    CREATE TABLE IF NOT EXISTS roles (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      code TEXT UNIQUE NOT NULL,
      name TEXT NOT NULL,
      description TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `;

  await sql`
    CREATE TABLE IF NOT EXISTS permissions (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      code TEXT UNIQUE NOT NULL,
      name TEXT NOT NULL,
      module TEXT NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `;

  // 6. Doctors
  await sql`
    CREATE TABLE IF NOT EXISTS doctors (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      user_id UUID UNIQUE REFERENCES hc_users(id) ON DELETE CASCADE,
      doctor_code TEXT UNIQUE NOT NULL,
      slug TEXT UNIQUE NOT NULL,
      full_name TEXT NOT NULL,
      photo_url TEXT,
      qualifications TEXT,
      speciality TEXT,
      medical_reg_no TEXT,
      phone TEXT,
      email TEXT,
      whatsapp_number TEXT,
      default_consultation_fee NUMERIC(10,2) NOT NULL DEFAULT 600,
      avg_consultation_minutes INT NOT NULL DEFAULT 12,
      max_daily_capacity INT NOT NULL DEFAULT 40,
      slot_config_json JSONB NOT NULL DEFAULT '{}'::jsonb,
      status TEXT NOT NULL DEFAULT 'active',
      verified BOOLEAN NOT NULL DEFAULT TRUE,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      deleted_at TIMESTAMPTZ
    )
  `;

  // 7. Doctor Clinic Memberships
  await sql`
    CREATE TABLE IF NOT EXISTS doctor_clinic_memberships (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      clinic_id UUID NOT NULL REFERENCES clinics(id) ON DELETE CASCADE,
      branch_id UUID REFERENCES clinic_branches(id) ON DELETE SET NULL,
      doctor_id UUID NOT NULL REFERENCES doctors(id) ON DELETE CASCADE,
      consultation_address TEXT,
      consultation_fee NUMERIC(10,2),
      consultation_timings_json JSONB NOT NULL DEFAULT '{}'::jsonb,
      available_days_json JSONB NOT NULL DEFAULT '["Mon","Tue","Wed","Thu","Fri","Sat"]'::jsonb,
      whatsapp_number TEXT,
      booking_slug TEXT,
      token_prefix TEXT NOT NULL DEFAULT 'A',
      is_primary BOOLEAN NOT NULL DEFAULT TRUE,
      status TEXT NOT NULL DEFAULT 'active',
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      UNIQUE (clinic_id, doctor_id)
    )
  `;

  // 8. Staff
  await sql`
    CREATE TABLE IF NOT EXISTS staff (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      user_id UUID UNIQUE REFERENCES hc_users(id) ON DELETE CASCADE,
      staff_code TEXT UNIQUE NOT NULL,
      full_name TEXT NOT NULL,
      phone TEXT,
      email TEXT,
      designation TEXT,
      department TEXT,
      status TEXT NOT NULL DEFAULT 'active',
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      deleted_at TIMESTAMPTZ
    )
  `;

  // 9. Staff Clinic Memberships
  await sql`
    CREATE TABLE IF NOT EXISTS staff_clinic_memberships (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      clinic_id UUID NOT NULL REFERENCES clinics(id) ON DELETE CASCADE,
      branch_id UUID REFERENCES clinic_branches(id) ON DELETE SET NULL,
      staff_id UUID NOT NULL REFERENCES staff(id) ON DELETE CASCADE,
      role_type TEXT NOT NULL DEFAULT 'receptionist',
      assigned_doctor_ids JSONB NOT NULL DEFAULT '[]'::jsonb,
      permissions_override JSONB NOT NULL DEFAULT '{}'::jsonb,
      status TEXT NOT NULL DEFAULT 'active',
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      UNIQUE (clinic_id, staff_id)
    )
  `;

  // 10. Patients
  await sql`
    CREATE TABLE IF NOT EXISTS patients (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      patient_code TEXT UNIQUE NOT NULL,
      clinic_id UUID NOT NULL REFERENCES clinics(id) ON DELETE CASCADE,
      full_name TEXT NOT NULL,
      dob TEXT,
      age INT,
      gender TEXT,
      phone TEXT NOT NULL,
      email TEXT,
      address TEXT,
      emergency_contact_name TEXT,
      emergency_contact_phone TEXT,
      blood_group TEXT,
      known_allergies TEXT,
      chronic_conditions TEXT,
      current_medications TEXT,
      preferred_language TEXT NOT NULL DEFAULT 'en',
      whatsapp_opt_in BOOLEAN NOT NULL DEFAULT TRUE,
      created_by UUID,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      deleted_at TIMESTAMPTZ
    )
  `;
  await sql`CREATE INDEX IF NOT EXISTS idx_patients_clinic_phone ON patients(clinic_id, phone)`;

  // 11. Doctor Schedules
  await sql`
    CREATE TABLE IF NOT EXISTS doctor_schedules (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      clinic_id UUID NOT NULL REFERENCES clinics(id) ON DELETE CASCADE,
      branch_id UUID REFERENCES clinic_branches(id) ON DELETE SET NULL,
      doctor_id UUID NOT NULL REFERENCES doctors(id) ON DELETE CASCADE,
      day_of_week INT,
      schedule_date TEXT,
      session_name TEXT NOT NULL DEFAULT 'Morning',
      start_time TEXT NOT NULL,
      end_time TEXT NOT NULL,
      break_start TEXT,
      break_end TEXT,
      slot_duration_minutes INT NOT NULL DEFAULT 15,
      capacity INT NOT NULL DEFAULT 25,
      is_leave BOOLEAN NOT NULL DEFAULT FALSE,
      notes TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `;

  // 12. Appointments
  await sql`
    CREATE TABLE IF NOT EXISTS appointments (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      booking_ref TEXT UNIQUE NOT NULL,
      clinic_id UUID NOT NULL REFERENCES clinics(id) ON DELETE CASCADE,
      branch_id UUID REFERENCES clinic_branches(id) ON DELETE SET NULL,
      doctor_id UUID NOT NULL REFERENCES doctors(id) ON DELETE CASCADE,
      patient_id UUID NOT NULL REFERENCES patients(id) ON DELETE CASCADE,
      appointment_date TEXT NOT NULL,
      slot_start TEXT,
      slot_end TEXT,
      visit_type TEXT NOT NULL DEFAULT 'scheduled',
      booking_source TEXT NOT NULL DEFAULT 'reception',
      patient_type TEXT NOT NULL DEFAULT 'returning',
      symptoms_json JSONB NOT NULL DEFAULT '[]'::jsonb,
      symptom_notes TEXT,
      status TEXT NOT NULL DEFAULT 'booked',
      consultation_fee NUMERIC(10,2) DEFAULT 0,
      notes TEXT,
      created_by UUID,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      cancelled_at TIMESTAMPTZ,
      cancellation_reason TEXT
    )
  `;
  await sql`CREATE INDEX IF NOT EXISTS idx_appts_clinic_doc_date ON appointments(clinic_id, doctor_id, appointment_date)`;

  // 13. Queue Sessions (atomic sequence counter per doctor/clinic/date/session)
  await sql`
    CREATE TABLE IF NOT EXISTS queue_sessions (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      clinic_id UUID NOT NULL REFERENCES clinics(id) ON DELETE CASCADE,
      branch_id UUID REFERENCES clinic_branches(id) ON DELETE SET NULL,
      doctor_id UUID NOT NULL REFERENCES doctors(id) ON DELETE CASCADE,
      session_date TEXT NOT NULL,
      session_name TEXT NOT NULL DEFAULT 'Default',
      token_prefix TEXT NOT NULL DEFAULT 'A',
      status TEXT NOT NULL DEFAULT 'active',
      paused_reason TEXT,
      next_token_seq INT NOT NULL DEFAULT 0,
      avg_consult_seconds INT NOT NULL DEFAULT 720,
      current_consult_started_at TIMESTAMPTZ,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      UNIQUE (clinic_id, doctor_id, session_date, session_name)
    )
  `;

  // 14. Queue Tokens
  await sql`
    CREATE TABLE IF NOT EXISTS queue_tokens (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      clinic_id UUID NOT NULL REFERENCES clinics(id) ON DELETE CASCADE,
      session_id UUID NOT NULL REFERENCES queue_sessions(id) ON DELETE CASCADE,
      doctor_id UUID NOT NULL REFERENCES doctors(id) ON DELETE CASCADE,
      appointment_id UUID UNIQUE REFERENCES appointments(id) ON DELETE CASCADE,
      patient_id UUID NOT NULL REFERENCES patients(id) ON DELETE CASCADE,
      token_number TEXT NOT NULL,
      token_seq INT NOT NULL,
      queue_position INT NOT NULL,
      priority_level TEXT NOT NULL DEFAULT 'normal',
      priority_authorised_by UUID,
      status TEXT NOT NULL DEFAULT 'booked',
      estimated_wait_min INT NOT NULL DEFAULT 0,
      estimated_wait_max INT NOT NULL DEFAULT 15,
      estimate_stale BOOLEAN NOT NULL DEFAULT FALSE,
      check_in_at TIMESTAMPTZ,
      consult_started_at TIMESTAMPTZ,
      consult_ended_at TIMESTAMPTZ,
      last_notified_wait_min INT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `;
  // Concurrency guarantee: two active tokens in the same session cannot have the same token_number
  await sql`
    CREATE UNIQUE INDEX IF NOT EXISTS uniq_active_token_per_session
    ON queue_tokens(session_id, token_number)
    WHERE status NOT IN ('cancelled', 'no_show')
  `;
  await sql`CREATE INDEX IF NOT EXISTS idx_queue_tokens_clinic_doc ON queue_tokens(clinic_id, doctor_id, status)`;

  // 15. Consultation Records
  await sql`
    CREATE TABLE IF NOT EXISTS consultation_records (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      clinic_id UUID NOT NULL REFERENCES clinics(id) ON DELETE CASCADE,
      doctor_id UUID NOT NULL REFERENCES doctors(id) ON DELETE CASCADE,
      patient_id UUID NOT NULL REFERENCES patients(id) ON DELETE CASCADE,
      appointment_id UUID REFERENCES appointments(id) ON DELETE SET NULL,
      visit_date TEXT NOT NULL,
      chief_complaint TEXT,
      clinical_notes TEXT,
      diagnosis TEXT,
      vitals_json JSONB NOT NULL DEFAULT '{}'::jsonb,
      advice TEXT,
      follow_up_date TEXT,
      visibility TEXT NOT NULL DEFAULT 'doctor_only',
      ocr_unverified BOOLEAN NOT NULL DEFAULT FALSE,
      created_by UUID,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `;

  // 16. Prescriptions
  await sql`
    CREATE TABLE IF NOT EXISTS prescriptions (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      clinic_id UUID NOT NULL REFERENCES clinics(id) ON DELETE CASCADE,
      doctor_id UUID NOT NULL REFERENCES doctors(id) ON DELETE CASCADE,
      patient_id UUID NOT NULL REFERENCES patients(id) ON DELETE CASCADE,
      appointment_id UUID REFERENCES appointments(id) ON DELETE SET NULL,
      consultation_id UUID REFERENCES consultation_records(id) ON DELETE SET NULL,
      prescription_type TEXT NOT NULL DEFAULT 'uploaded_photo',
      file_url TEXT,
      file_mime TEXT,
      items_json JSONB NOT NULL DEFAULT '[]'::jsonb,
      notes TEXT,
      issued_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      created_by UUID,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `;

  // 17. Patient Documents
  await sql`
    CREATE TABLE IF NOT EXISTS patient_documents (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      clinic_id UUID NOT NULL REFERENCES clinics(id) ON DELETE CASCADE,
      patient_id UUID NOT NULL REFERENCES patients(id) ON DELETE CASCADE,
      uploaded_by_user_id UUID,
      uploaded_by_role TEXT,
      doctor_id UUID REFERENCES doctors(id) ON DELETE SET NULL,
      category TEXT NOT NULL DEFAULT 'other',
      title TEXT NOT NULL,
      document_date TEXT,
      file_name TEXT NOT NULL,
      file_mime TEXT NOT NULL DEFAULT 'application/pdf',
      file_size INT DEFAULT 0,
      storage_key TEXT,
      file_data_url TEXT,
      notes TEXT,
      visibility TEXT NOT NULL DEFAULT 'clinic_shared',
      ocr_text TEXT,
      ocr_verified BOOLEAN NOT NULL DEFAULT FALSE,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      deleted_at TIMESTAMPTZ
    )
  `;

  // 18. Consent Requests
  await sql`
    CREATE TABLE IF NOT EXISTS consent_requests (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      request_token TEXT UNIQUE NOT NULL,
      clinic_id UUID NOT NULL REFERENCES clinics(id) ON DELETE CASCADE,
      patient_id UUID NOT NULL REFERENCES patients(id) ON DELETE CASCADE,
      requesting_doctor_id UUID NOT NULL REFERENCES doctors(id) ON DELETE CASCADE,
      source_doctor_id UUID REFERENCES doctors(id) ON DELETE SET NULL,
      requested_categories_json JSONB NOT NULL DEFAULT '[]'::jsonb,
      purpose TEXT NOT NULL,
      requested_duration_hours INT NOT NULL DEFAULT 24,
      status TEXT NOT NULL DEFAULT 'pending',
      channel TEXT NOT NULL DEFAULT 'whatsapp',
      expires_at TIMESTAMPTZ NOT NULL,
      responded_at TIMESTAMPTZ,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `;

  // 19. Patient Consents
  await sql`
    CREATE TABLE IF NOT EXISTS patient_consents (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      clinic_id UUID NOT NULL REFERENCES clinics(id) ON DELETE CASCADE,
      patient_id UUID NOT NULL REFERENCES patients(id) ON DELETE CASCADE,
      consent_request_id UUID REFERENCES consent_requests(id) ON DELETE SET NULL,
      granted_to_doctor_id UUID REFERENCES doctors(id) ON DELETE CASCADE,
      scope TEXT NOT NULL DEFAULT 'one_time',
      allowed_categories_json JSONB NOT NULL DEFAULT '[]'::jsonb,
      allowed_document_ids_json JSONB NOT NULL DEFAULT '[]'::jsonb,
      purpose TEXT,
      otp_verified BOOLEAN NOT NULL DEFAULT FALSE,
      granted_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      expires_at TIMESTAMPTZ,
      revoked_at TIMESTAMPTZ,
      revoke_reason TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `;

  // 20. Record Access Permissions
  await sql`
    CREATE TABLE IF NOT EXISTS record_access_permissions (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      clinic_id UUID NOT NULL REFERENCES clinics(id) ON DELETE CASCADE,
      patient_id UUID NOT NULL REFERENCES patients(id) ON DELETE CASCADE,
      consent_id UUID NOT NULL REFERENCES patient_consents(id) ON DELETE CASCADE,
      doctor_id UUID NOT NULL REFERENCES doctors(id) ON DELETE CASCADE,
      document_id UUID REFERENCES patient_documents(id) ON DELETE CASCADE,
      consultation_id UUID REFERENCES consultation_records(id) ON DELETE CASCADE,
      access_mode TEXT NOT NULL DEFAULT 'read',
      used_count INT NOT NULL DEFAULT 0,
      max_uses INT,
      expires_at TIMESTAMPTZ,
      revoked_at TIMESTAMPTZ,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `;

  // 21. Bills
  await sql`
    CREATE TABLE IF NOT EXISTS bills (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      bill_number TEXT UNIQUE NOT NULL,
      clinic_id UUID NOT NULL REFERENCES clinics(id) ON DELETE CASCADE,
      branch_id UUID REFERENCES clinic_branches(id) ON DELETE SET NULL,
      doctor_id UUID REFERENCES doctors(id) ON DELETE SET NULL,
      patient_id UUID NOT NULL REFERENCES patients(id) ON DELETE CASCADE,
      appointment_id UUID REFERENCES appointments(id) ON DELETE SET NULL,
      line_items_json JSONB NOT NULL DEFAULT '[]'::jsonb,
      subtotal NUMERIC(10,2) NOT NULL DEFAULT 0,
      discount NUMERIC(10,2) NOT NULL DEFAULT 0,
      tax NUMERIC(10,2) NOT NULL DEFAULT 0,
      total_amount NUMERIC(10,2) NOT NULL DEFAULT 0,
      paid_amount NUMERIC(10,2) NOT NULL DEFAULT 0,
      balance_amount NUMERIC(10,2) NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'unpaid',
      created_by UUID,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `;

  // 22. Payments
  await sql`
    CREATE TABLE IF NOT EXISTS payments (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      receipt_number TEXT UNIQUE NOT NULL,
      clinic_id UUID NOT NULL REFERENCES clinics(id) ON DELETE CASCADE,
      bill_id UUID NOT NULL REFERENCES bills(id) ON DELETE CASCADE,
      patient_id UUID NOT NULL REFERENCES patients(id) ON DELETE CASCADE,
      amount NUMERIC(10,2) NOT NULL,
      method TEXT NOT NULL DEFAULT 'upi',
      reference_id TEXT,
      status TEXT NOT NULL DEFAULT 'completed',
      paid_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      recorded_by UUID,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `;

  // 23. Visit Packs
  await sql`
    CREATE TABLE IF NOT EXISTS visit_packs (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      pack_token TEXT UNIQUE NOT NULL,
      clinic_id UUID NOT NULL REFERENCES clinics(id) ON DELETE CASCADE,
      doctor_id UUID NOT NULL REFERENCES doctors(id) ON DELETE CASCADE,
      patient_id UUID NOT NULL REFERENCES patients(id) ON DELETE CASCADE,
      appointment_id UUID REFERENCES appointments(id) ON DELETE SET NULL,
      consultation_id UUID REFERENCES consultation_records(id) ON DELETE SET NULL,
      prescription_id UUID REFERENCES prescriptions(id) ON DELETE SET NULL,
      bill_id UUID REFERENCES bills(id) ON DELETE SET NULL,
      summary_json JSONB NOT NULL DEFAULT '{}'::jsonb,
      access_otp_hash TEXT,
      expires_at TIMESTAMPTZ NOT NULL,
      download_count INT NOT NULL DEFAULT 0,
      last_accessed_at TIMESTAMPTZ,
      sent_via_whatsapp BOOLEAN NOT NULL DEFAULT FALSE,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `;

  // 24. Follow Ups
  await sql`
    CREATE TABLE IF NOT EXISTS follow_ups (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      clinic_id UUID NOT NULL REFERENCES clinics(id) ON DELETE CASCADE,
      doctor_id UUID NOT NULL REFERENCES doctors(id) ON DELETE CASCADE,
      patient_id UUID NOT NULL REFERENCES patients(id) ON DELETE CASCADE,
      appointment_id UUID REFERENCES appointments(id) ON DELETE SET NULL,
      due_date TEXT NOT NULL,
      reason TEXT,
      status TEXT NOT NULL DEFAULT 'pending',
      reminded_at TIMESTAMPTZ,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `;

  // 24b. Diagnostic Orders (Phase 6 Diagnostic Centre workflow)
  await sql`
    CREATE TABLE IF NOT EXISTS diagnostic_orders (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      order_number TEXT UNIQUE NOT NULL,
      clinic_id UUID NOT NULL REFERENCES clinics(id) ON DELETE CASCADE,
      branch_id UUID REFERENCES clinic_branches(id) ON DELETE SET NULL,
      patient_id UUID NOT NULL REFERENCES patients(id) ON DELETE CASCADE,
      doctor_id UUID REFERENCES doctors(id) ON DELETE SET NULL,
      test_name TEXT NOT NULL,
      modality TEXT NOT NULL DEFAULT 'pathology',
      sample_status TEXT NOT NULL DEFAULT 'ordered',
      report_summary TEXT,
      created_by UUID,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `;

  // 25. Suppliers
  await sql`
    CREATE TABLE IF NOT EXISTS suppliers (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      clinic_id UUID NOT NULL REFERENCES clinics(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      contact_person TEXT,
      phone TEXT,
      email TEXT,
      gst_number TEXT,
      address TEXT,
      categories_json JSONB NOT NULL DEFAULT '[]'::jsonb,
      payment_terms TEXT,
      status TEXT NOT NULL DEFAULT 'active',
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `;

  // 26. Inventory Items
  await sql`
    CREATE TABLE IF NOT EXISTS inventory_items (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      clinic_id UUID NOT NULL REFERENCES clinics(id) ON DELETE CASCADE,
      branch_id UUID REFERENCES clinic_branches(id) ON DELETE SET NULL,
      sku TEXT NOT NULL,
      name TEXT NOT NULL,
      category TEXT NOT NULL DEFAULT 'medical_disposable',
      unit TEXT NOT NULL DEFAULT 'pcs',
      current_stock INT NOT NULL DEFAULT 0,
      min_stock_level INT NOT NULL DEFAULT 10,
      batch_number TEXT,
      expiry_date TEXT,
      unit_cost NUMERIC(10,2) DEFAULT 0,
      supplier_id UUID REFERENCES suppliers(id) ON DELETE SET NULL,
      low_stock_alert BOOLEAN NOT NULL DEFAULT FALSE,
      status TEXT NOT NULL DEFAULT 'active',
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `;

  // 27. Inventory Transactions
  await sql`
    CREATE TABLE IF NOT EXISTS inventory_transactions (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      clinic_id UUID NOT NULL REFERENCES clinics(id) ON DELETE CASCADE,
      item_id UUID NOT NULL REFERENCES inventory_items(id) ON DELETE CASCADE,
      txn_type TEXT NOT NULL,
      quantity INT NOT NULL,
      previous_stock INT NOT NULL,
      new_stock INT NOT NULL,
      batch_number TEXT,
      reference_note TEXT,
      performed_by UUID,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `;

  // 28. Purchase Orders & Items
  await sql`
    CREATE TABLE IF NOT EXISTS purchase_orders (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      po_number TEXT UNIQUE NOT NULL,
      clinic_id UUID NOT NULL REFERENCES clinics(id) ON DELETE CASCADE,
      supplier_id UUID REFERENCES suppliers(id) ON DELETE SET NULL,
      status TEXT NOT NULL DEFAULT 'draft',
      quotations_json JSONB NOT NULL DEFAULT '[]'::jsonb,
      total_amount NUMERIC(10,2) NOT NULL DEFAULT 0,
      authorised_by UUID,
      ordered_at TIMESTAMPTZ,
      received_at TIMESTAMPTZ,
      notes TEXT,
      created_by UUID,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `;

  await sql`
    CREATE TABLE IF NOT EXISTS purchase_order_items (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      po_id UUID NOT NULL REFERENCES purchase_orders(id) ON DELETE CASCADE,
      inventory_item_id UUID REFERENCES inventory_items(id) ON DELETE SET NULL,
      item_name TEXT NOT NULL,
      quantity INT NOT NULL,
      unit_price NUMERIC(10,2) NOT NULL DEFAULT 0,
      total_price NUMERIC(10,2) NOT NULL DEFAULT 0,
      received_quantity INT NOT NULL DEFAULT 0
    )
  `;

  // 29. Clinic Expenses
  await sql`
    CREATE TABLE IF NOT EXISTS clinic_expenses (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      clinic_id UUID NOT NULL REFERENCES clinics(id) ON DELETE CASCADE,
      branch_id UUID REFERENCES clinic_branches(id) ON DELETE SET NULL,
      category TEXT NOT NULL,
      description TEXT NOT NULL,
      amount NUMERIC(10,2) NOT NULL,
      expense_date TEXT NOT NULL,
      vendor_name TEXT,
      payment_method TEXT DEFAULT 'bank_transfer',
      invoice_ref TEXT,
      recorded_by UUID,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `;

  // 30. Staff Attendance
  await sql`
    CREATE TABLE IF NOT EXISTS staff_attendance (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      clinic_id UUID NOT NULL REFERENCES clinics(id) ON DELETE CASCADE,
      staff_id UUID NOT NULL REFERENCES staff(id) ON DELETE CASCADE,
      attendance_date TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'present',
      check_in_time TEXT,
      check_out_time TEXT,
      notes TEXT,
      marked_by UUID,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      UNIQUE (clinic_id, staff_id, attendance_date)
    )
  `;

  // 31. Clinic Documents (non-patient operational documents)
  await sql`
    CREATE TABLE IF NOT EXISTS clinic_documents (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      clinic_id UUID NOT NULL REFERENCES clinics(id) ON DELETE CASCADE,
      category TEXT NOT NULL,
      title TEXT NOT NULL,
      file_name TEXT NOT NULL,
      file_data_url TEXT,
      expiry_date TEXT,
      allowed_roles_json JSONB NOT NULL DEFAULT '["clinic_admin","operations_staff"]'::jsonb,
      uploaded_by UUID,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `;

  // 32. Tasks
  await sql`
    CREATE TABLE IF NOT EXISTS tasks (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      clinic_id UUID NOT NULL REFERENCES clinics(id) ON DELETE CASCADE,
      assigned_to_user_id UUID REFERENCES hc_users(id) ON DELETE SET NULL,
      related_patient_id UUID REFERENCES patients(id) ON DELETE SET NULL,
      category TEXT NOT NULL DEFAULT 'general',
      title TEXT NOT NULL,
      description TEXT,
      due_date TEXT,
      priority TEXT NOT NULL DEFAULT 'medium',
      status TEXT NOT NULL DEFAULT 'pending',
      reminder_at TIMESTAMPTZ,
      completed_at TIMESTAMPTZ,
      created_by UUID,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `;

  // 33. Notifications
  await sql`
    CREATE TABLE IF NOT EXISTS notifications (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      clinic_id UUID REFERENCES clinics(id) ON DELETE CASCADE,
      user_id UUID REFERENCES hc_users(id) ON DELETE CASCADE,
      patient_id UUID REFERENCES patients(id) ON DELETE CASCADE,
      channel TEXT NOT NULL DEFAULT 'in_app',
      title TEXT NOT NULL,
      message TEXT NOT NULL,
      payload_json JSONB NOT NULL DEFAULT '{}'::jsonb,
      status TEXT NOT NULL DEFAULT 'unread',
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `;

  // 34. WhatsApp Integrations & Stateful Conversation Sessions
  await sql`
    CREATE TABLE IF NOT EXISTS whatsapp_integrations (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      clinic_id UUID NOT NULL REFERENCES clinics(id) ON DELETE CASCADE,
      doctor_id UUID REFERENCES doctors(id) ON DELETE CASCADE,
      mode TEXT NOT NULL DEFAULT 'clinic_shared',
      phone_number_id TEXT,
      display_phone_number TEXT NOT NULL,
      waba_id TEXT,
      verify_token TEXT,
      webhook_secret TEXT,
      booking_slug TEXT UNIQUE NOT NULL,
      active BOOLEAN NOT NULL DEFAULT TRUE,
      status TEXT NOT NULL DEFAULT 'mock_sandbox',
      last_webhook_at TIMESTAMPTZ,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `;

  await sql`
    CREATE TABLE IF NOT EXISTS whatsapp_sessions (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      clinic_id UUID NOT NULL REFERENCES clinics(id) ON DELETE CASCADE,
      doctor_id UUID REFERENCES doctors(id) ON DELETE SET NULL,
      integration_id UUID REFERENCES whatsapp_integrations(id) ON DELETE CASCADE,
      patient_phone TEXT NOT NULL,
      state TEXT NOT NULL DEFAULT 'menu',
      context_json JSONB NOT NULL DEFAULT '{}'::jsonb,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      UNIQUE (integration_id, patient_phone)
    )
  `;

  // 35. OTP Verifications
  await sql`
    CREATE TABLE IF NOT EXISTS otp_verifications (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      subject_type TEXT NOT NULL,
      subject_id TEXT NOT NULL,
      phone TEXT NOT NULL,
      otp_hash TEXT NOT NULL,
      demo_otp_preview TEXT,
      expires_at TIMESTAMPTZ NOT NULL,
      verified_at TIMESTAMPTZ,
      attempts INT NOT NULL DEFAULT 0,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `;

  // 36. Audit Logs
  await sql`
    CREATE TABLE IF NOT EXISTS audit_logs (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      clinic_id UUID REFERENCES clinics(id) ON DELETE SET NULL,
      user_id UUID,
      actor_role TEXT,
      action TEXT NOT NULL,
      entity_type TEXT NOT NULL,
      entity_id TEXT,
      patient_id UUID,
      appointment_id UUID,
      previous_value_json JSONB,
      updated_value_json JSONB,
      ip_address TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `;
  await sql`CREATE INDEX IF NOT EXISTS idx_audit_logs_clinic_created ON audit_logs(clinic_id, created_at DESC)`;

  // 37. Webhook Idempotency & Document Access Token Replay Guard
  await sql`
    CREATE TABLE IF NOT EXISTS whatsapp_webhook_events (
      message_id TEXT PRIMARY KEY,
      clinic_id UUID REFERENCES clinics(id) ON DELETE SET NULL,
      processed_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `;
  await sql`
    CREATE TABLE IF NOT EXISTS razorpay_webhook_events (
      event_id TEXT PRIMARY KEY,
      event_type TEXT NOT NULL,
      processed_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `;
  await sql`
    CREATE TABLE IF NOT EXISTS document_access_tokens (
      jti TEXT PRIMARY KEY,
      document_id UUID NOT NULL REFERENCES patient_documents(id) ON DELETE CASCADE,
      clinic_id UUID NOT NULL REFERENCES clinics(id) ON DELETE CASCADE,
      patient_id UUID NOT NULL REFERENCES patients(id) ON DELETE CASCADE,
      issued_to_user_id UUID,
      max_uses INT NOT NULL DEFAULT 3,
      used_count INT NOT NULL DEFAULT 0,
      expires_at TIMESTAMPTZ NOT NULL,
      revoked_at TIMESTAMPTZ,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `;
  await sql`CREATE INDEX IF NOT EXISTS idx_bills_clinic_patient ON bills(clinic_id, patient_id)`;
  await sql`CREATE INDEX IF NOT EXISTS idx_payments_clinic_ref ON payments(clinic_id, reference_id)`;

  // Seed Roles & Permissions tables
  for (const roleCode of Object.keys(ROLE_PERMISSIONS)) {
    const roleName = roleCode.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
    await sql`
      INSERT INTO roles (code, name, description)
      VALUES (${roleCode}, ${roleName}, ${`Standard ${roleName} role`})
      ON CONFLICT (code) DO NOTHING
    `;
    for (const permCode of ROLE_PERMISSIONS[roleCode]) {
      const mod = permCode.split('_').slice(1).join('_') || 'general';
      await sql`
        INSERT INTO permissions (code, name, module)
        VALUES (${permCode}, ${permCode.replace(/_/g, ' ')}, ${mod})
        ON CONFLICT (code) DO NOTHING
      `;
    }
  }

  // Enable PostgreSQL Row-Level Security on core tenant-isolated tables
  // Policy allows access when app.current_clinic_id is unset (service/admin queries that filter explicitly)
  // OR matches clinic_id when a tenant session variable is bound.
  const rlsTables = [
    'patients',
    'appointments',
    'queue_sessions',
    'queue_tokens',
    'consultation_records',
    'prescriptions',
    'patient_documents',
    'bills',
    'payments',
    'inventory_items',
    'clinic_expenses',
  ];
  for (const tbl of rlsTables) {
    try {
      await sql.unsafe(`ALTER TABLE ${tbl} ENABLE ROW LEVEL SECURITY`);
      await sql.unsafe(`DROP POLICY IF EXISTS tenant_isolation_${tbl} ON ${tbl}`);
      await sql.unsafe(`
        CREATE POLICY tenant_isolation_${tbl} ON ${tbl}
        USING (
          current_setting('app.current_clinic_id', true) IS NULL
          OR current_setting('app.current_clinic_id', true) = ''
          OR clinic_id::text = current_setting('app.current_clinic_id', true)
        )
      `);
    } catch {
      // Some managed roles may not allow ALTER TABLE RLS; explicit clinic_id WHERE clauses remain enforced everywhere.
    }
  }

  _migrated = true;
}
