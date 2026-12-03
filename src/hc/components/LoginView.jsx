import React, { useState, useEffect } from 'react';
import { ShieldCheck, Stethoscope, Users, Building2, Lock, KeyRound, ArrowRight, Smartphone } from 'lucide-react';
import { hcFetch, setStoredToken } from '../apiClient.js';

const DEMO_ACCOUNTS = [
  { label: 'Super Admin', email: 'superadmin@clinicos.in', role: 'Platform Owner', badge: 'bg-slate-900 text-white' },
  { label: 'Clinic Admin', email: 'admin@aarogyacare.in', role: 'Aarogya Care Clinic', badge: 'bg-teal-600 text-white' },
  { label: 'Dr. Aarav Sharma', email: 'dr.sharma@aarogyacare.in', role: 'General Physician', badge: 'bg-sky-700 text-white' },
  { label: 'Dr. Priya Mehta', email: 'dr.mehta@aarogyacare.in', role: 'Paediatrics', badge: 'bg-sky-700 text-white' },
  { label: 'Sneha Joshi', email: 'sneha@aarogyacare.in', role: 'Receptionist (Unified)', badge: 'bg-emerald-700 text-white' },
  { label: 'Kavita Deshmukh', email: 'kavita@aarogyacare.in', role: 'Operations Staff', badge: 'bg-amber-700 text-white' },
];

export default function LoginView({ doctorSlug, onLoginSuccess, onNavigate }) {
  const [mode, setMode] = useState('login'); // 'login' | 'activate' | 'forgot' | 'reset'
  const [email, setEmail] = useState('admin@aarogyacare.in');
  const [password, setPassword] = useState('Clinic@2026');
  const [mfaRequired, setMfaRequired] = useState(false);
  const [mfaCode, setMfaCode] = useState('');
  const [demoOtp, setDemoOtp] = useState('');
  const [inviteToken, setInviteToken] = useState('');
  const [resetToken, setResetToken] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [enableMfa, setEnableMfa] = useState(false);
  const [doctorBanner, setDoctorBanner] = useState(null);
  const [bootstrap, setBootstrap] = useState({ initialized: true, demoAvailable: true });
  const [setupForm, setSetupForm] = useState({ fullName: '', email: '', password: '' });
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  useEffect(() => {
    hcFetch('/auth/bootstrap-status', { token: '' })
      .then((res) => setBootstrap(res))
      .catch(() => {});
    if (doctorSlug) {
      hcFetch(`/clinic/doctor-by-slug?slug=${encodeURIComponent(doctorSlug)}`)
        .then((res) => setDoctorBanner(res.doctor))
        .catch(() => setDoctorBanner(null));
    }
  }, [doctorSlug]);

  async function runBootstrap(payload) {
    setError('');
    setNotice('');
    setLoading(true);
    try {
      const res = await hcFetch('/auth/bootstrap', { method: 'POST', body: payload, token: '' });
      setBootstrap({ initialized: true, demoAvailable: payload.mode === 'demo' });
      if (payload.mode === 'demo') {
        setEmail('superadmin@clinicos.in');
        setPassword('Clinic@2026');
        setNotice(res.message || 'Demo clinic loaded. Tap Sign In below.');
      } else {
        setEmail(res.user.email);
        setPassword(payload.password);
        setNotice(`Super Admin ${res.user.email} created. Sign in below.`);
      }
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }

  async function handleLogin(e) {
    e.preventDefault();
    setError('');
    setNotice('');
    setLoading(true);
    try {
      const res = await hcFetch('/auth/login', {
        method: 'POST',
        body: { email, password, mfaCode: mfaRequired ? mfaCode : undefined },
        token: '',
      });
      if (res.mfaRequired) {
        setMfaRequired(true);
        setDemoOtp(res.demoOtpPreview || '');
        setNotice(res.message);
      } else {
        setStoredToken(res.token);
        onLoginSuccess(res);
      }
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }

  async function handleActivate(e) {
    e.preventDefault();
    setError('');
    setLoading(true);
    try {
      const res = await hcFetch('/auth/activate', {
        method: 'POST',
        body: { inviteToken, password: newPassword, enableMfa },
        token: '',
      });
      setNotice(res.message);
      setEmail(res.email);
      setPassword(newPassword);
      setMode('login');
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }

  async function handleForgot(e) {
    e.preventDefault();
    setError('');
    setLoading(true);
    try {
      const res = await hcFetch('/auth/forgot-password', {
        method: 'POST',
        body: { email },
        token: '',
      });
      setNotice(res.message + (res.demoResetToken ? ` (Demo token: ${res.demoResetToken})` : ''));
      if (res.demoResetToken) setResetToken(res.demoResetToken);
      setMode('reset');
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }

  async function handleReset(e) {
    e.preventDefault();
    setError('');
    setLoading(true);
    try {
      const res = await hcFetch('/auth/reset-password', {
        method: 'POST',
        body: { resetToken, newPassword },
        token: '',
      });
      setNotice(res.message);
      setPassword(newPassword);
      setMode('login');
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="min-h-screen bg-slate-50 flex flex-col lg:flex-row">
      {/* Left Brand & Architecture Summary */}
      <div className="lg:w-5/12 bg-slate-900 text-white p-8 lg:p-12 flex flex-col justify-between">
        <div>
          <div className="flex items-center gap-3 mb-10">
            <div className="w-10 h-10 rounded-xl bg-teal-600 flex items-center justify-center shadow-sm">
              <Stethoscope className="w-5 h-5 text-white" />
            </div>
            <div>
              <div className="text-lg font-semibold tracking-tight">ClinicOS</div>
              <div className="text-xs text-slate-400">Healthcare Operations Platform · India</div>
            </div>
          </div>

          {doctorBanner ? (
            <div className="mb-8 p-5 rounded-xl bg-slate-800/80 border border-slate-700">
              <div className="text-xs uppercase tracking-wider text-teal-400 font-semibold mb-1">
                Doctor Portal Login
              </div>
              <div className="text-xl font-semibold">{doctorBanner.full_name}</div>
              <div className="text-sm text-slate-300 mt-1">{doctorBanner.qualifications} · {doctorBanner.speciality}</div>
              <div className="text-xs text-slate-400 mt-2">{doctorBanner.clinic_name} · {doctorBanner.clinic_city}</div>
              <button
                type="button"
                onClick={() => onNavigate(`/book/${doctorBanner.slug}`)}
                className="mt-4 inline-flex items-center gap-1.5 text-xs font-medium text-teal-400 hover:text-teal-300"
              >
                Patient? Book appointment without logging in <ArrowRight className="w-3.5 h-3.5" />
              </button>
            </div>
          ) : (
            <h1 className="text-3xl lg:text-4xl font-semibold tracking-tight leading-tight mb-4">
              Unified Clinic OS for Doctors, Reception & Operations.
            </h1>
          )}

          <p className="text-sm text-slate-300 leading-relaxed max-w-md mb-8">
            Multi-tenant clinic management built for independent and multi-doctor clinics across Mumbai — connecting WhatsApp bookings, real-time queues, dynamic wait-time estimation, consent-controlled medical records, and clinic operations.
          </p>

          <div className="space-y-3 text-sm text-slate-300">
            <div className="flex items-center gap-3">
              <Building2 className="w-4 h-4 text-teal-400 shrink-0" />
              <span>Model B Multi-Tenant Isolation (Clinics + Solo Practitioners)</span>
            </div>
            <div className="flex items-center gap-3">
              <Users className="w-4 h-4 text-teal-400 shrink-0" />
              <span>Unified Multi-Doctor Reception Desk & Individual Doctor Dashboards</span>
            </div>
            <div className="flex items-center gap-3">
              <ShieldCheck className="w-4 h-4 text-teal-400 shrink-0" />
              <span>DPDP Act 2023 Consent Workflow, OTP Visit Packs & Full Audit Trail</span>
            </div>
          </div>
        </div>

        <div className="pt-8 mt-8 border-t border-slate-800 flex flex-wrap gap-3 text-xs">
          <button
            type="button"
            onClick={() => onNavigate('/patient')}
            className="px-3 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 inline-flex items-center gap-1.5"
          >
            <Smartphone className="w-3.5 h-3.5 text-teal-400" /> Patient Live Queue Portal
          </button>
          <button
            type="button"
            onClick={() => onNavigate('/book/dr-sharma')}
            className="px-3 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200"
          >
            Book Dr. Sharma
          </button>
          <button
            type="button"
            onClick={() => onNavigate('/paymint')}
            className="px-3 py-2 rounded-lg bg-slate-800/60 hover:bg-slate-700 text-slate-400"
          >
            Paymint Legacy App
          </button>
        </div>
      </div>

      {/* Right Auth Form */}
      <div className="flex-1 flex items-center justify-center p-6 lg:p-12">
        <div className="w-full max-w-md bg-white rounded-2xl border border-slate-200 shadow-sm p-7">
          <div className="flex items-center justify-between mb-6">
            <div>
              <h2 className="text-xl font-semibold text-slate-900">
                {mode === 'login' && 'Sign in to ClinicOS'}
                {mode === 'activate' && 'Activate Staff / Doctor Account'}
                {mode === 'forgot' && 'Password Recovery'}
                {mode === 'reset' && 'Set New Password'}
              </h2>
              <p className="text-xs text-slate-500 mt-1">Role-based access for authorised clinic personnel</p>
            </div>
            <Lock className="w-5 h-5 text-teal-600" />
          </div>

          {error && (
            <div className="mb-4 p-3 rounded-lg bg-rose-50 border border-rose-200 text-xs text-rose-700 font-medium">
              {error}
            </div>
          )}
          {notice && (
            <div className="mb-4 p-3 rounded-lg bg-teal-50 border border-teal-200 text-xs text-teal-800 font-medium">
              {notice}
            </div>
          )}

          {!bootstrap.initialized && (
            <div className="mb-5 p-4 rounded-xl bg-amber-50 border border-amber-200 space-y-3">
              <div>
                <div className="text-xs font-semibold text-amber-900">First-Time Setup Required (Empty Database)</div>
                <p className="text-[11px] text-amber-800 mt-0.5">
                  No accounts exist in this database yet. Load the fictional Mumbai demo clinic to test immediately, or create your own Super Admin account.
                </p>
              </div>
              <button
                type="button"
                disabled={loading}
                onClick={() => runBootstrap({ mode: 'demo' })}
                className="w-full py-2 px-3 rounded-lg bg-teal-600 hover:bg-teal-700 text-white text-xs font-medium disabled:opacity-50"
              >
                {loading ? 'Initialising...' : 'Load Fictional Mumbai Demo Clinic (Password: Clinic@2026)'}
              </button>
              <div className="pt-2 border-t border-amber-200/70 space-y-2">
                <div className="text-[11px] font-medium text-amber-900">Or create a custom Super Admin:</div>
                <input
                  placeholder="Full Name"
                  value={setupForm.fullName}
                  onChange={(e) => setSetupForm({ ...setupForm, fullName: e.target.value })}
                  className="w-full px-3 py-1.5 text-xs rounded-lg border border-amber-300 bg-white"
                />
                <input
                  type="email"
                  placeholder="Admin Email"
                  value={setupForm.email}
                  onChange={(e) => setSetupForm({ ...setupForm, email: e.target.value })}
                  className="w-full px-3 py-1.5 text-xs rounded-lg border border-amber-300 bg-white"
                />
                <input
                  type="password"
                  placeholder="Password (min 8 chars)"
                  value={setupForm.password}
                  onChange={(e) => setSetupForm({ ...setupForm, password: e.target.value })}
                  className="w-full px-3 py-1.5 text-xs rounded-lg border border-amber-300 bg-white"
                />
                <button
                  type="button"
                  disabled={loading}
                  onClick={() => runBootstrap({ mode: 'admin', ...setupForm })}
                  className="w-full py-1.5 px-3 rounded-lg bg-slate-900 text-white text-xs font-medium disabled:opacity-50"
                >
                  Create Custom Super Admin
                </button>
              </div>
            </div>
          )}

          {mode === 'login' && (
            <form onSubmit={handleLogin} className="space-y-4">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Work Email</label>
                <input
                  type="email"
                  required
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  className="w-full px-3.5 py-2.5 text-sm rounded-lg border border-slate-300 focus:outline-none focus:ring-2 focus:ring-teal-500/30 focus:border-teal-600"
                  placeholder="doctor@clinic.in"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Password</label>
                <input
                  type="password"
                  required
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  className="w-full px-3.5 py-2.5 text-sm rounded-lg border border-slate-300 focus:outline-none focus:ring-2 focus:ring-teal-500/30 focus:border-teal-600"
                />
              </div>

              {mfaRequired && (
                <div className="p-3 rounded-lg bg-slate-50 border border-slate-200 space-y-2">
                  <label className="block text-xs font-medium text-slate-700">
                    MFA Verification Code {demoOtp ? `(Demo OTP: ${demoOtp})` : ''}
                  </label>
                  <input
                    type="text"
                    required
                    value={mfaCode}
                    onChange={(e) => setMfaCode(e.target.value)}
                    placeholder="Enter 6-digit code"
                    className="w-full px-3 py-2 text-sm rounded-lg border border-slate-300"
                  />
                </div>
              )}

              <button
                type="submit"
                disabled={loading}
                className="w-full py-2.5 px-4 rounded-lg bg-slate-900 hover:bg-slate-800 text-white text-sm font-medium transition disabled:opacity-50"
              >
                {loading ? 'Signing in...' : mfaRequired ? 'Verify MFA & Sign In' : 'Sign In'}
              </button>

              <div className="flex items-center justify-between text-xs text-slate-500 pt-1">
                <button type="button" onClick={() => setMode('activate')} className="hover:text-teal-700 font-medium">
                  Have an invite token? Activate
                </button>
                <button type="button" onClick={() => setMode('forgot')} className="hover:text-teal-700 font-medium">
                  Forgot password?
                </button>
              </div>
            </form>
          )}

          {mode === 'activate' && (
            <form onSubmit={handleActivate} className="space-y-3.5">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Invite Activation Token</label>
                <input
                  required
                  value={inviteToken}
                  onChange={(e) => setInviteToken(e.target.value)}
                  className="w-full px-3 py-2 text-sm rounded-lg border border-slate-300"
                  placeholder="Paste invite token"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Establish Password (min 8 chars)</label>
                <input
                  type="password"
                  required
                  minLength={8}
                  value={newPassword}
                  onChange={(e) => setNewPassword(e.target.value)}
                  className="w-full px-3 py-2 text-sm rounded-lg border border-slate-300"
                />
              </div>
              <label className="flex items-center gap-2 text-xs text-slate-600">
                <input type="checkbox" checked={enableMfa} onChange={(e) => setEnableMfa(e.target.checked)} />
                Enable Multi-Factor Authentication (MFA)
              </label>
              <button type="submit" disabled={loading} className="w-full py-2.5 rounded-lg bg-teal-600 text-white text-sm font-medium">
                {loading ? 'Activating...' : 'Activate Account'}
              </button>
              <button type="button" onClick={() => setMode('login')} className="w-full text-xs text-slate-500 hover:text-slate-800">
                Back to Sign In
              </button>
            </form>
          )}

          {mode === 'forgot' && (
            <form onSubmit={handleForgot} className="space-y-3.5">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Registered Email</label>
                <input
                  type="email"
                  required
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  className="w-full px-3 py-2 text-sm rounded-lg border border-slate-300"
                />
              </div>
              <button type="submit" disabled={loading} className="w-full py-2.5 rounded-lg bg-slate-900 text-white text-sm font-medium">
                Request Reset Token
              </button>
              <button type="button" onClick={() => setMode('login')} className="w-full text-xs text-slate-500">
                Back to Sign In
              </button>
            </form>
          )}

          {mode === 'reset' && (
            <form onSubmit={handleReset} className="space-y-3.5">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Reset Token</label>
                <input
                  required
                  value={resetToken}
                  onChange={(e) => setResetToken(e.target.value)}
                  className="w-full px-3 py-2 text-sm rounded-lg border border-slate-300"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">New Password</label>
                <input
                  type="password"
                  required
                  minLength={8}
                  value={newPassword}
                  onChange={(e) => setNewPassword(e.target.value)}
                  className="w-full px-3 py-2 text-sm rounded-lg border border-slate-300"
                />
              </div>
              <button type="submit" disabled={loading} className="w-full py-2.5 rounded-lg bg-teal-600 text-white text-sm font-medium">
                Update Password
              </button>
            </form>
          )}

          {/* Quick Fictional Demo Role Selector (shown when demo accounts are available or DB not yet initialised) */}
          {(bootstrap.demoAvailable || !bootstrap.initialized) && (
            <div className="mt-6 pt-5 border-t border-slate-100">
              <div className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-slate-400 mb-2.5">
                <KeyRound className="w-3.5 h-3.5" /> Sandbox Demo Accounts (Password: Clinic@2026)
              </div>
              <div className="grid grid-cols-2 gap-2">
                {DEMO_ACCOUNTS.map((acc) => (
                  <button
                    key={acc.email}
                    type="button"
                    onClick={() => {
                      setEmail(acc.email);
                      setPassword('Clinic@2026');
                      setMode('login');
                      setMfaRequired(false);
                    }}
                    className="text-left p-2 rounded-lg border border-slate-200 hover:border-teal-500 hover:bg-teal-50/40 transition"
                  >
                    <div className="text-xs font-semibold text-slate-800 truncate">{acc.label}</div>
                    <div className="text-[11px] text-slate-500 truncate">{acc.role}</div>
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
