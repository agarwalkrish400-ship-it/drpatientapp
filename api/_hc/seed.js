import { hashPassword } from './auth.js';

export async function ensureSeedData(sql) {
  const existing = await sql`SELECT id FROM hc_users WHERE email = 'superadmin@clinicos.in' LIMIT 1`;
  if (existing.length > 0) return { seeded: false };

  const today = new Date().toISOString().slice(0, 10);
  const demoPasswordHash = hashPassword('Clinic@2026');

  // 1. Platform Super Admin
  const [superAdmin] = await sql`
    INSERT INTO hc_users (email, phone, password_hash, full_name, role, status, verified)
    VALUES ('superadmin@clinicos.in', '+919820000001', ${demoPasswordHash}, 'Arjun Deshpande (Platform Admin)', 'super_admin', 'active', TRUE)
    RETURNING id
  `;

  // 2. Primary Multi-Doctor Clinic (Bandra West, Mumbai)
  const [org1] = await sql`
    INSERT INTO organisations (name, slug, subscription_plan, subscription_status, billing_email, owner_user_id)
    VALUES ('Aarogya Healthcare Group', 'aarogya-healthcare', 'growth_multi_doctor', 'active', 'billing@aarogyacare.in', ${superAdmin.id})
    RETURNING id
  `;

  const [clinic1] = await sql`
    INSERT INTO clinics (
      organisation_id, name, slug, clinic_type, phone, email, whatsapp_number,
      address, city, state, pincode, gst_number, registration_number, status, verified
    ) VALUES (
      ${org1.id}, 'Aarogya Care Clinic', 'aarogya-care-bandra', 'multi_doctor',
      '+912226401100', 'desk@aarogyacare.in', '+919820112200',
      '204, Emerald Plaza, Hill Road, Bandra West', 'Mumbai', 'Maharashtra', '400050',
      '27AABCA1234F1Z5', 'MH-MUM-CLN-40219', 'active', TRUE
    )
    RETURNING id
  `;

  const [branch1] = await sql`
    INSERT INTO clinic_branches (clinic_id, name, code, address, city, phone, is_primary)
    VALUES (${clinic1.id}, 'Bandra West Main', 'BDR-01', '204, Emerald Plaza, Hill Road, Bandra West', 'Mumbai', '+912226401100', TRUE)
    RETURNING id
  `;

  // Clinic Admin
  const [clinicAdminUser] = await sql`
    INSERT INTO hc_users (email, phone, password_hash, full_name, role, status, verified)
    VALUES ('admin@aarogyacare.in', '+919820112201', ${demoPasswordHash}, 'Meera Kulkarni', 'clinic_admin', 'active', TRUE)
    RETURNING id
  `;
  const [clinicAdminStaff] = await sql`
    INSERT INTO staff (user_id, staff_code, full_name, phone, email, designation, department)
    VALUES (${clinicAdminUser.id}, 'STF-001', 'Meera Kulkarni', '+919820112201', 'admin@aarogyacare.in', 'Clinic Administrator', 'Administration')
    RETURNING id
  `;
  await sql`
    INSERT INTO staff_clinic_memberships (clinic_id, branch_id, staff_id, role_type)
    VALUES (${clinic1.id}, ${branch1.id}, ${clinicAdminStaff.id}, 'clinic_admin')
  `;

  // 3 Doctors at Aarogya Care Clinic
  const doctorSeeds = [
    {
      code: 'DOC-SHARMA',
      slug: 'dr-sharma',
      email: 'dr.sharma@aarogyacare.in',
      phone: '+919820112210',
      wa: '+919820112210',
      name: 'Dr. Aarav Sharma',
      qual: 'MBBS, MD (General Medicine)',
      spec: 'General Physician & Internal Medicine',
      reg: 'MMC-2014-08421',
      fee: 700,
      avgMin: 12,
      prefix: 'A',
      timings: { morning: '09:30 - 13:30', evening: '17:00 - 21:00' },
    },
    {
      code: 'DOC-MEHTA',
      slug: 'dr-mehta',
      email: 'dr.mehta@aarogyacare.in',
      phone: '+919820112211',
      wa: '+919820112211',
      name: 'Dr. Priya Mehta',
      qual: 'MBBS, DNB (Paediatrics)',
      spec: 'Paediatrics & Child Care',
      reg: 'MMC-2016-11904',
      fee: 800,
      avgMin: 15,
      prefix: 'M',
      timings: { morning: '10:00 - 14:00', evening: '17:30 - 20:30' },
    },
    {
      code: 'DOC-KAPOOR',
      slug: 'dr-kapoor',
      email: 'dr.kapoor@aarogyacare.in',
      phone: '+919820112212',
      wa: '+919820112212',
      name: 'Dr. Vikram Kapoor',
      qual: 'MBBS, DDVL (Dermatology)',
      spec: 'Dermatology & Skin Clinic',
      reg: 'MMC-2015-09332',
      fee: 900,
      avgMin: 10,
      prefix: 'K',
      timings: { morning: '10:30 - 14:00', evening: '16:30 - 20:00' },
    },
  ];

  const doctorIds = [];
  for (const d of doctorSeeds) {
    const [u] = await sql`
      INSERT INTO hc_users (email, phone, password_hash, full_name, role, status, verified)
      VALUES (${d.email}, ${d.phone}, ${demoPasswordHash}, ${d.name}, 'doctor', 'active', TRUE)
      RETURNING id
    `;
    const [doc] = await sql`
      INSERT INTO doctors (
        user_id, doctor_code, slug, full_name, qualifications, speciality,
        medical_reg_no, phone, email, whatsapp_number, default_consultation_fee,
        avg_consultation_minutes, max_daily_capacity, status, verified
      ) VALUES (
        ${u.id}, ${d.code}, ${d.slug}, ${d.name}, ${d.qual}, ${d.spec},
        ${d.reg}, ${d.phone}, ${d.email}, ${d.wa}, ${d.fee},
        ${d.avgMin}, 40, 'active', TRUE
      )
      RETURNING id
    `;
    doctorIds.push({ id: doc.id, userId: u.id, ...d });

    await sql`
      INSERT INTO doctor_clinic_memberships (
        clinic_id, branch_id, doctor_id, consultation_address, consultation_fee,
        consultation_timings_json, whatsapp_number, booking_slug, token_prefix
      ) VALUES (
        ${clinic1.id}, ${branch1.id}, ${doc.id},
        '204, Emerald Plaza, Hill Road, Bandra West, Mumbai',
        ${d.fee}, ${JSON.stringify(d.timings)}::jsonb, ${d.wa}, ${d.slug}, ${d.prefix}
      )
    `;

    // WhatsApp dedicated integration per doctor
    await sql`
      INSERT INTO whatsapp_integrations (
        clinic_id, doctor_id, mode, display_phone_number, booking_slug, active, status
      ) VALUES (
        ${clinic1.id}, ${doc.id}, 'doctor_dedicated', ${d.wa}, ${d.slug}, TRUE, 'mock_sandbox'
      )
    `;

    // Doctor Schedules (Mon-Sat)
    for (let dow = 1; dow <= 6; dow++) {
      await sql`
        INSERT INTO doctor_schedules (
          clinic_id, branch_id, doctor_id, day_of_week, session_name,
          start_time, end_time, break_start, break_end, slot_duration_minutes, capacity
        ) VALUES (
          ${clinic1.id}, ${branch1.id}, ${doc.id}, ${dow}, 'Morning',
          '09:30', '13:30', '11:30', '11:45', ${d.avgMin}, 20
        )
      `;
    }
  }

  // Shared Clinic WhatsApp integration
  await sql`
    INSERT INTO whatsapp_integrations (
      clinic_id, doctor_id, mode, display_phone_number, booking_slug, active, status
    ) VALUES (
      ${clinic1.id}, NULL, 'clinic_shared', '+919820112200', 'aarogya-care-bandra', TRUE, 'mock_sandbox'
    )
  `;

  // 2 Receptionists + 1 Operations Staff
  const staffSeeds = [
    {
      code: 'STF-002',
      email: 'sneha@aarogyacare.in',
      phone: '+919820112221',
      name: 'Sneha Joshi',
      designation: 'Senior Receptionist',
      dept: 'Front Desk',
      roleType: 'receptionist',
    },
    {
      code: 'STF-003',
      email: 'rohit@aarogyacare.in',
      phone: '+919820112222',
      name: 'Rohit Nair',
      designation: 'Front Desk Coordinator',
      dept: 'Front Desk',
      roleType: 'receptionist',
    },
    {
      code: 'STF-004',
      email: 'kavita@aarogyacare.in',
      phone: '+919820112223',
      name: 'Kavita Deshmukh',
      designation: 'Clinic Operations Lead',
      dept: 'Operations',
      roleType: 'operations_staff',
    },
  ];
  for (const s of staffSeeds) {
    const [u] = await sql`
      INSERT INTO hc_users (email, phone, password_hash, full_name, role, status, verified)
      VALUES (${s.email}, ${s.phone}, ${demoPasswordHash}, ${s.name}, ${s.roleType}, 'active', TRUE)
      RETURNING id
    `;
    const [st] = await sql`
      INSERT INTO staff (user_id, staff_code, full_name, phone, email, designation, department)
      VALUES (${u.id}, ${s.code}, ${s.name}, ${s.phone}, ${s.email}, ${s.designation}, ${s.dept})
      RETURNING id
    `;
    await sql`
      INSERT INTO staff_clinic_memberships (clinic_id, branch_id, staff_id, role_type, assigned_doctor_ids)
      VALUES (${clinic1.id}, ${branch1.id}, ${st.id}, ${s.roleType}, ${JSON.stringify(doctorIds.map(x => x.id))}::jsonb)
    `;
    await sql`
      INSERT INTO staff_attendance (clinic_id, staff_id, attendance_date, status, check_in_time)
      VALUES (${clinic1.id}, ${st.id}, ${today}, 'present', '09:00')
    `;
  }

  // Solo Doctor Clinic (Model B also supports solo practitioners cleanly)
  const [soloOrg] = await sql`
    INSERT INTO organisations (name, slug, subscription_plan, subscription_status, billing_email)
    VALUES ('Dr. Kulkarni Family Clinic', 'kulkarni-family-clinic', 'solo_doctor', 'active', 'dr.kulkarni@dadarclinic.in')
    RETURNING id
  `;
  const [soloClinic] = await sql`
    INSERT INTO clinics (
      organisation_id, name, slug, clinic_type, phone, email, whatsapp_number,
      address, city, state, pincode, registration_number, status, verified
    ) VALUES (
      ${soloOrg.id}, 'Dr. Kulkarni Family Clinic', 'kulkarni-dadar', 'solo_doctor',
      '+912224145500', 'desk@dadarclinic.in', '+919820334400',
      '12, Shivaji Park Road, Dadar West', 'Mumbai', 'Maharashtra', '400028',
      'MH-MUM-CLN-41902', 'active', TRUE
    )
    RETURNING id
  `;
  const [soloUser] = await sql`
    INSERT INTO hc_users (email, phone, password_hash, full_name, role, status, verified)
    VALUES ('dr.kulkarni@dadarclinic.in', '+919820334401', ${demoPasswordHash}, 'Dr. Rajesh Kulkarni', 'doctor', 'active', TRUE)
    RETURNING id
  `;
  const [soloDoc] = await sql`
    INSERT INTO doctors (
      user_id, doctor_code, slug, full_name, qualifications, speciality,
      medical_reg_no, phone, email, whatsapp_number, default_consultation_fee, avg_consultation_minutes
    ) VALUES (
      ${soloUser.id}, 'DOC-KULKARNI', 'dr-kulkarni', 'Dr. Rajesh Kulkarni', 'MBBS, MD', 'Family Medicine',
      'MMC-2011-05112', '+919820334401', 'dr.kulkarni@dadarclinic.in', '+919820334400', 500, 12
    )
    RETURNING id
  `;
  await sql`
    INSERT INTO doctor_clinic_memberships (clinic_id, doctor_id, consultation_fee, whatsapp_number, booking_slug, token_prefix)
    VALUES (${soloClinic.id}, ${soloDoc.id}, 500, '+919820334400', 'dr-kulkarni', 'A')
  `;

  // Sample Fictional Patients in Aarogya Care Clinic
  const patientSeeds = [
    {
      code: 'PAT-1001',
      name: 'Ramesh Verma',
      age: 42,
      gender: 'Male',
      phone: '+919820550001',
      lang: 'hi',
      allergies: 'Penicillin',
      conditions: 'Type 2 Diabetes, Hypertension',
      meds: 'Metformin 500mg, Amlodipine 5mg',
      address: 'Pali Hill, Bandra West, Mumbai',
    },
    {
      code: 'PAT-1002',
      name: 'Ananya Deshmukh',
      age: 31,
      gender: 'Female',
      phone: '+919820550002',
      lang: 'mr',
      allergies: 'None known',
      conditions: 'Seasonal Allergic Rhinitis',
      meds: 'Cetirizine PRN',
      address: 'Carter Road, Bandra West, Mumbai',
    },
    {
      code: 'PAT-1003',
      name: 'Siddharth Rao',
      age: 36,
      gender: 'Male',
      phone: '+919820550003',
      lang: 'en',
      allergies: 'Sulfa drugs',
      conditions: 'Migraine',
      meds: 'Sumatriptan PRN',
      address: 'Santacruz West, Mumbai',
    },
    {
      code: 'PAT-1004',
      name: 'Fatima Merchant',
      age: 58,
      gender: 'Female',
      phone: '+919820550004',
      lang: 'en',
      allergies: 'Aspirin',
      conditions: 'Hypothyroidism',
      meds: 'Levothyroxine 50mcg',
      address: 'Chapel Road, Bandra West, Mumbai',
    },
  ];

  const patients = [];
  for (const p of patientSeeds) {
    const [pt] = await sql`
      INSERT INTO patients (
        patient_code, clinic_id, full_name, age, gender, phone, address,
        known_allergies, chronic_conditions, current_medications, preferred_language
      ) VALUES (
        ${p.code}, ${clinic1.id}, ${p.name}, ${p.age}, ${p.gender}, ${p.phone}, ${p.address},
        ${p.allergies}, ${p.conditions}, ${p.meds}, ${p.lang}
      )
      RETURNING id, full_name, phone
    `;
    patients.push(pt);
  }

  // Queue Sessions & Tokens for Today across Dr. Sharma, Dr. Mehta, Dr. Kapoor
  const drSharma = doctorIds[0];
  const drMehta = doctorIds[1];
  const [sharmaSess] = await sql`
    INSERT INTO queue_sessions (clinic_id, branch_id, doctor_id, session_date, session_name, token_prefix, status, next_token_seq, avg_consult_seconds, current_consult_started_at)
    VALUES (${clinic1.id}, ${branch1.id}, ${drSharma.id}, ${today}, 'Default', 'A', 'active', 4, 720, NOW() - INTERVAL '14 minutes')
    RETURNING id
  `;
  const [mehtaSess] = await sql`
    INSERT INTO queue_sessions (clinic_id, branch_id, doctor_id, session_date, session_name, token_prefix, status, next_token_seq, avg_consult_seconds, current_consult_started_at)
    VALUES (${clinic1.id}, ${branch1.id}, ${drMehta.id}, ${today}, 'Default', 'M', 'active', 2, 900, NOW() - INTERVAL '5 minutes')
    RETURNING id
  `;

  // Create 4 appointments + tokens for Dr. Sharma (1 completed, 1 in_consultation overrun, 2 waiting)
  const sharmaQueueData = [
    { pt: patients[0], ref: 'BK-A001', tok: 'A001', seq: 1, pos: 1, status: 'completed', slot: '09:30', src: 'whatsapp', type: 'returning', waitMin: 0, waitMax: 0 },
    { pt: patients[1], ref: 'BK-A002', tok: 'A002', seq: 2, pos: 2, status: 'in_consultation', slot: '09:45', src: 'web', type: 'returning', waitMin: 0, waitMax: 5 },
    { pt: patients[2], ref: 'BK-A003', tok: 'A003', seq: 3, pos: 3, status: 'waiting', slot: '10:00', src: 'whatsapp', type: 'returning', waitMin: 10, waitMax: 20 },
    { pt: patients[3], ref: 'BK-A004', tok: 'A004', seq: 4, pos: 4, status: 'waiting', slot: '10:15', src: 'reception', type: 'new', waitMin: 22, waitMax: 35 },
  ];
  for (const item of sharmaQueueData) {
    const [appt] = await sql`
      INSERT INTO appointments (
        booking_ref, clinic_id, branch_id, doctor_id, patient_id, appointment_date,
        slot_start, visit_type, booking_source, patient_type, symptoms_json, status, consultation_fee
      ) VALUES (
        ${item.ref}, ${clinic1.id}, ${branch1.id}, ${drSharma.id}, ${item.pt.id}, ${today},
        ${item.slot}, 'scheduled', ${item.src}, ${item.type}, '["Fever","Cough"]'::jsonb, ${item.status}, 700
      )
      RETURNING id
    `;
    await sql`
      INSERT INTO queue_tokens (
        clinic_id, session_id, doctor_id, appointment_id, patient_id, token_number,
        token_seq, queue_position, status, estimated_wait_min, estimated_wait_max,
        consult_started_at, consult_ended_at
      ) VALUES (
        ${clinic1.id}, ${sharmaSess.id}, ${drSharma.id}, ${appt.id}, ${item.pt.id}, ${item.tok},
        ${item.seq}, ${item.pos}, ${item.status}, ${item.waitMin}, ${item.waitMax},
        ${item.status === 'in_consultation' ? new Date(Date.now() - 14 * 60000).toISOString() : null},
        ${item.status === 'completed' ? new Date(Date.now() - 20 * 60000).toISOString() : null}
      )
    `;
  }

  // Dr. Mehta 2 appointments
  const mehtaQueueData = [
    { pt: patients[1], ref: 'BK-M001', tok: 'M001', seq: 1, pos: 1, status: 'in_consultation', slot: '10:00', src: 'whatsapp', type: 'returning', waitMin: 0, waitMax: 5 },
    { pt: patients[2], ref: 'BK-M002', tok: 'M002', seq: 2, pos: 2, status: 'waiting', slot: '10:15', src: 'reception', type: 'returning', waitMin: 10, waitMax: 20 },
  ];
  for (const item of mehtaQueueData) {
    const [appt] = await sql`
      INSERT INTO appointments (
        booking_ref, clinic_id, branch_id, doctor_id, patient_id, appointment_date,
        slot_start, visit_type, booking_source, patient_type, status, consultation_fee
      ) VALUES (
        ${item.ref}, ${clinic1.id}, ${branch1.id}, ${drMehta.id}, ${item.pt.id}, ${today},
        ${item.slot}, 'scheduled', ${item.src}, ${item.type}, ${item.status}, 800
      )
      RETURNING id
    `;
    await sql`
      INSERT INTO queue_tokens (
        clinic_id, session_id, doctor_id, appointment_id, patient_id, token_number,
        token_seq, queue_position, status, estimated_wait_min, estimated_wait_max, consult_started_at
      ) VALUES (
        ${clinic1.id}, ${mehtaSess.id}, ${drMehta.id}, ${appt.id}, ${item.pt.id}, ${item.tok},
        ${item.seq}, ${item.pos}, ${item.status}, ${item.waitMin}, ${item.waitMax},
        ${item.status === 'in_consultation' ? new Date(Date.now() - 5 * 60000).toISOString() : null}
      )
    `;
  }

  // Sample Consultation Record & Prescription for Patient 0 under Dr. Sharma (doctor_only restricted note + clinic_shared summary)
  const [cons1] = await sql`
    INSERT INTO consultation_records (
      clinic_id, doctor_id, patient_id, visit_date, chief_complaint,
      clinical_notes, diagnosis, vitals_json, advice, follow_up_date, visibility
    ) VALUES (
      ${clinic1.id}, ${drSharma.id}, ${patients[0].id}, ${today},
      'Persistent dry cough and mild fever for 3 days',
      'Chest clear on auscultation. Restricted clinical assessment: monitor HbA1c next visit.',
      'Viral upper respiratory tract infection',
      '{"bp":"132/84","pulse":82,"temp":"100.1 F","spo2":"98%"}'::jsonb,
      'Hydration, steam inhalation, follow-up in 5 days if fever persists.',
      ${new Date(Date.now() + 5 * 86400000).toISOString().slice(0, 10)},
      'doctor_only'
    )
    RETURNING id
  `;
  const [rx1] = await sql`
    INSERT INTO prescriptions (
      clinic_id, doctor_id, patient_id, consultation_id, prescription_type,
      items_json, notes
    ) VALUES (
      ${clinic1.id}, ${drSharma.id}, ${patients[0].id}, ${cons1.id}, 'typed',
      '[{"drug":"Paracetamol 650mg","dose":"1 tab SOS for fever","duration":"3 days"},{"drug":"Ambroxol Syrup","dose":"5ml TID","duration":"5 days"}]'::jsonb,
      'Take after meals'
    )
    RETURNING id
  `;
  await sql`
    INSERT INTO patient_documents (
      clinic_id, patient_id, doctor_id, category, title, document_date,
      file_name, file_mime, notes, visibility
    ) VALUES (
      ${clinic1.id}, ${patients[0].id}, ${drSharma.id}, 'lab_report',
      'Complete Blood Count & HbA1c Panel', ${today},
      'cbc_hba1c_ramesh.pdf', 'application/pdf', 'HbA1c 6.9% - stable', 'doctor_specific'
    )
  `;
  await sql`
    INSERT INTO follow_ups (clinic_id, doctor_id, patient_id, due_date, reason, status)
    VALUES (${clinic1.id}, ${drSharma.id}, ${patients[0].id}, ${new Date(Date.now() + 5 * 86400000).toISOString().slice(0, 10)}, 'Post-viral cough & BP review', 'pending')
  `;

  // Billing & Payment for completed A001
  const [bill1] = await sql`
    INSERT INTO bills (
      bill_number, clinic_id, branch_id, doctor_id, patient_id,
      line_items_json, subtotal, total_amount, paid_amount, balance_amount, status
    ) VALUES (
      'INV-2026-001', ${clinic1.id}, ${branch1.id}, ${drSharma.id}, ${patients[0].id},
      '[{"label":"Consultation - Dr. Aarav Sharma","amount":700}]'::jsonb, 700, 700, 700, 0, 'paid'
    )
    RETURNING id
  `;
  await sql`
    INSERT INTO payments (receipt_number, clinic_id, bill_id, patient_id, amount, method, reference_id, status)
    VALUES ('RCPT-2026-001', ${clinic1.id}, ${bill1.id}, ${patients[0].id}, 700, 'upi', 'UPI4192837412', 'completed')
  `;

  // Suppliers & Inventory (including one near low stock)
  const [sup1] = await sql`
    INSERT INTO suppliers (clinic_id, name, contact_person, phone, email, gst_number, address, categories_json, payment_terms)
    VALUES (
      ${clinic1.id}, 'MedSupply Mumbai Distributors', 'Harshad Parekh', '+919821004455',
      'orders@medsupplymumbai.in', '27AABCM9988K1Z2', 'Andheri East MIDC, Mumbai',
      '["medical_disposable","sanitisation","consumables"]'::jsonb, 'Net 15 days'
    )
    RETURNING id
  `;
  const invSeeds = [
    { sku: 'INV-GLV-M', name: 'Nitrile Examination Gloves (Medium)', cat: 'gloves', unit: 'boxes', stock: 18, min: 10, batch: 'GLV-26A', exp: '2028-04-30', cost: 420 },
    { sku: 'INV-MSK-3P', name: '3-Ply Surgical Face Masks', cat: 'masks', unit: 'boxes', stock: 8, min: 10, batch: 'MSK-26B', exp: '2028-01-31', cost: 180 },
    { sku: 'INV-SYR-5ML', name: 'Disposable Syringes 5ml', cat: 'syringes', unit: 'pcs', stock: 120, min: 50, batch: 'SYR-26C', exp: '2027-11-30', cost: 6 },
    { sku: 'INV-SAN-500', name: 'Clinical Hand Sanitiser 500ml', cat: 'sanitisation', unit: 'bottles', stock: 4, min: 6, batch: 'SAN-26D', exp: '2027-06-30', cost: 210 },
  ];
  for (const item of invSeeds) {
    await sql`
      INSERT INTO inventory_items (
        clinic_id, branch_id, sku, name, category, unit, current_stock,
        min_stock_level, batch_number, expiry_date, unit_cost, supplier_id, low_stock_alert
      ) VALUES (
        ${clinic1.id}, ${branch1.id}, ${item.sku}, ${item.name}, ${item.cat}, ${item.unit},
        ${item.stock}, ${item.min}, ${item.batch}, ${item.exp}, ${item.cost}, ${sup1.id},
        ${item.stock <= item.min}
      )
    `;
  }

  // Expenses & Tasks
  await sql`
    INSERT INTO clinic_expenses (clinic_id, branch_id, category, description, amount, expense_date, vendor_name, payment_method)
    VALUES
      (${clinic1.id}, ${branch1.id}, 'rent', 'Clinic Premises Rent - Bandra West', 85000, ${today}, 'Emerald Plaza Properties', 'bank_transfer'),
      (${clinic1.id}, ${branch1.id}, 'electricity', 'BEST Commercial Power Bill', 11400, ${today}, 'BEST Undertaking', 'upi')
  `;
  await sql`
    INSERT INTO tasks (clinic_id, related_patient_id, category, title, description, due_date, priority, status)
    VALUES
      (${clinic1.id}, ${patients[0].id}, 'follow_up_call', 'Follow-up call for Ramesh Verma', 'Confirm fever resolution and schedule review if needed', ${today}, 'high', 'pending'),
      (${clinic1.id}, NULL, 'consumable_order', 'Reorder 3-Ply Surgical Masks & Hand Sanitiser', 'Stock below minimum threshold', ${today}, 'high', 'pending')
  `;

  await sql`
    INSERT INTO audit_logs (clinic_id, user_id, actor_role, action, entity_type, entity_id, updated_value_json)
    VALUES (${clinic1.id}, ${superAdmin.id}, 'super_admin', 'SEED_PLATFORM', 'clinic', ${clinic1.id}, '{"clinic":"Aarogya Care Clinic"}'::jsonb)
  `;

  return { seeded: true, clinicId: clinic1.id, soloClinicId: soloClinic.id, prescriptionId: rx1.id };
}
