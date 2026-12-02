import React, { useState, useEffect } from 'react';
import {
  LayoutDashboard,
  CalendarDays,
  ListOrdered,
  Users,
  FileHeart,
  PackageCheck,
  Receipt,
  Package,
  Truck,
  UserCog,
  Calendar,
  CheckSquare,
  BarChart3,
  Settings,
  Shield,
  LogOut,
  Menu,
  X,
  Bell,
  Stethoscope,
  FlaskConical,
} from 'lucide-react';
import { hcFetch, getStoredToken, setStoredToken } from './apiClient.js';
import LoginView from './components/LoginView.jsx';
import SuperAdminPanel from './components/SuperAdminPanel.jsx';
import OverviewAndQueue from './components/OverviewAndQueue.jsx';
import PatientsAndRecords from './components/PatientsAndRecords.jsx';
import OperationsModules from './components/OperationsModules.jsx';
import {
  PatientQueuePortal,
  DoctorPublicBookingPage,
  PatientConsentPage,
  VisitPackPublicPage,
} from './components/PatientPublicPages.jsx';

const NAV_ITEMS = [
  { id: 'overview', label: 'Overview', icon: LayoutDashboard, roles: ['clinic_admin', 'doctor', 'receptionist', 'operations_staff'] },
  { id: 'appointments', label: 'Appointments', icon: CalendarDays, roles: ['clinic_admin', 'doctor', 'receptionist'] },
  { id: 'live_queue', label: 'Live Queue', icon: ListOrdered, roles: ['clinic_admin', 'doctor', 'receptionist'] },
  { id: 'patients', label: 'Patients', icon: Users, roles: ['clinic_admin', 'doctor', 'receptionist'] },
  { id: 'medical_records', label: 'Medical Records', icon: FileHeart, roles: ['doctor', 'receptionist', 'clinic_admin'] },
  { id: 'visit_packs', label: 'Visit Packs', icon: PackageCheck, roles: ['clinic_admin', 'doctor', 'receptionist'] },
  { id: 'diagnostics', label: 'Diagnostics', icon: FlaskConical, roles: ['clinic_admin', 'doctor', 'receptionist', 'operations_staff'] },
  { id: 'billing', label: 'Billing', icon: Receipt, roles: ['clinic_admin', 'receptionist', 'doctor'] },
  { id: 'inventory', label: 'Inventory', icon: Package, roles: ['clinic_admin', 'operations_staff', 'receptionist'] },
  { id: 'procurement', label: 'Procurement', icon: Truck, roles: ['clinic_admin', 'operations_staff'] },
  { id: 'staff', label: 'Staff', icon: UserCog, roles: ['clinic_admin'] },
  { id: 'timetable', label: 'Timetable', icon: Calendar, roles: ['clinic_admin', 'doctor', 'receptionist'] },
  { id: 'tasks', label: 'Tasks', icon: CheckSquare, roles: ['clinic_admin', 'doctor', 'receptionist', 'operations_staff'] },
  { id: 'reports', label: 'Reports', icon: BarChart3, roles: ['clinic_admin', 'doctor', 'operations_staff'] },
  { id: 'settings', label: 'Settings', icon: Settings, roles: ['clinic_admin', 'doctor', 'receptionist'] },
];

export default function HealthcareApp({ pathname, onNavigate }) {
  const [user, setUser] = useState(null);
  const [clinicInfo, setClinicInfo] = useState(null);
  const [booting, setBooting] = useState(true);
  const [activeNav, setActiveNav] = useState('overview');
  const [selectedPatientId, setSelectedPatientId] = useState('');
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [notifications, setNotifications] = useState([]);
  const [showNotifs, setShowNotifs] = useState(false);

  // Public patient routes (accessible without staff login)
  if (pathname.startsWith('/patient')) {
    const ref = new URLSearchParams(window.location.search).get('ref') || '';
    return <PatientQueuePortal initialRef={ref} onNavigate={onNavigate} />;
  }
  if (pathname.startsWith('/book/')) {
    const slug = pathname.replace('/book/', '').split('/')[0];
    return <DoctorPublicBookingPage slug={slug} onNavigate={onNavigate} />;
  }
  if (pathname.startsWith('/consent/')) {
    const token = pathname.replace('/consent/', '').split('/')[0];
    return <PatientConsentPage token={token} onNavigate={onNavigate} />;
  }
  if (pathname.startsWith('/pack/')) {
    const token = pathname.replace('/pack/', '').split('/')[0];
    return <VisitPackPublicPage token={token} onNavigate={onNavigate} />;
  }

  const doctorRouteSlug = pathname.startsWith('/doctor/') ? pathname.replace('/doctor/', '').split('/')[0] : null;

  async function hydrateSession() {
    const tok = getStoredToken();
    if (!tok) {
      setBooting(false);
      return;
    }
    try {
      const me = await hcFetch('/auth/me');
      setUser(me.user);
      if (me.user.role === 'super_admin') {
        setActiveNav('super_admin');
      } else if (me.user.primary_clinic_id) {
        const [cRes, nRes] = await Promise.all([
          hcFetch('/clinic/overview').catch(() => null),
          hcFetch('/clinic/notifications').catch(() => ({ notifications: [] })),
        ]);
        if (cRes) setClinicInfo(cRes);
        setNotifications(nRes?.notifications || []);
      }
    } catch {
      setStoredToken('');
      setUser(null);
    } finally {
      setBooting(false);
    }
  }

  useEffect(() => {
    hydrateSession();
  }, []);

  function handleLoginSuccess(res) {
    setUser(res.user);
    if (res.user.role === 'super_admin') {
      setActiveNav('super_admin');
    } else {
      setActiveNav('overview');
      hydrateSession();
    }
  }

  function handleLogout() {
    setStoredToken('');
    setUser(null);
    setClinicInfo(null);
  }

  if (booting) {
    return (
      <div className="min-h-screen bg-slate-50 flex items-center justify-center text-sm text-slate-500">
        Initialising ClinicOS...
      </div>
    );
  }

  if (!user) {
    return (
      <LoginView
        doctorSlug={doctorRouteSlug}
        onLoginSuccess={handleLoginSuccess}
        onNavigate={onNavigate}
      />
    );
  }

  const visibleNav =
    user.role === 'super_admin'
      ? [{ id: 'super_admin', label: 'Platform Super Admin', icon: Shield }]
      : NAV_ITEMS.filter((item) => item.roles.includes(user.role));

  const unreadCount = notifications.filter((n) => n.status === 'unread').length;

  return (
    <div className="min-h-screen bg-slate-50 flex flex-col lg:flex-row">
      {/* Sidebar Desktop */}
      <aside className={`fixed inset-y-0 left-0 z-40 w-64 bg-slate-900 text-slate-100 flex flex-col transition-transform lg:static lg:translate-x-0 no-print ${mobileMenuOpen ? 'translate-x-0' : '-translate-x-full'}`}>
        <div className="p-5 border-b border-slate-800 flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-lg bg-teal-600 flex items-center justify-center">
              <Stethoscope className="w-4 h-4 text-white" />
            </div>
            <div>
              <div className="font-semibold text-sm tracking-tight">ClinicOS</div>
              <div className="text-[11px] text-slate-400 truncate max-w-[140px]">
                {clinicInfo?.clinic?.name || 'Platform Admin'}
              </div>
            </div>
          </div>
          <button onClick={() => setMobileMenuOpen(false)} className="lg:hidden text-slate-400">
            <X className="w-5 h-5" />
          </button>
        </div>

        <nav className="flex-1 p-3 space-y-1 overflow-y-auto">
          {visibleNav.map((item) => {
            const Icon = item.icon;
            const active = activeNav === item.id;
            return (
              <button
                key={item.id}
                onClick={() => {
                  setActiveNav(item.id);
                  setMobileMenuOpen(false);
                }}
                className={`w-full flex items-center gap-2.5 px-3 py-2 rounded-lg text-xs font-medium transition ${
                  active ? 'bg-teal-600 text-white' : 'text-slate-300 hover:bg-slate-800 hover:text-white'
                }`}
              >
                <Icon className="w-4 h-4 shrink-0" />
                <span>{item.label}</span>
              </button>
            );
          })}
        </nav>

        <div className="p-4 border-t border-slate-800 space-y-3 text-xs">
          <div>
            <div className="font-medium text-white truncate">{user.full_name}</div>
            <div className="text-[11px] text-slate-400 capitalize">{user.role.replace('_', ' ')}</div>
            {user.doctor_slug && (
              <div className="text-[10px] font-mono text-teal-400 mt-0.5">/doctor/{user.doctor_slug}</div>
            )}
          </div>
          <div className="flex items-center justify-between gap-2">
            <button onClick={() => onNavigate('/patient')} className="text-[11px] text-slate-400 hover:text-white">
              Patient Portal
            </button>
            <button onClick={() => onNavigate('/paymint')} className="text-[11px] text-slate-400 hover:text-white">
              Paymint
            </button>
            <button onClick={handleLogout} className="inline-flex items-center gap-1 text-rose-400 hover:text-rose-300 font-medium">
              <LogOut className="w-3.5 h-3.5" /> Exit
            </button>
          </div>
        </div>
      </aside>

      {/* Main Content Area */}
      <div className="flex-1 flex flex-col min-w-0">
        {/* Topbar */}
        <header className="bg-white border-b border-slate-200 px-4 lg:px-8 h-14 flex items-center justify-between no-print">
          <div className="flex items-center gap-3">
            <button onClick={() => setMobileMenuOpen(true)} className="lg:hidden p-1.5 rounded-lg border border-slate-200">
              <Menu className="w-4 h-4 text-slate-700" />
            </button>
            <span className="text-xs font-medium text-slate-500">
              {clinicInfo?.clinic ? `${clinicInfo.clinic.name} · ${clinicInfo.clinic.city}` : 'Multi-Tenant Platform Console'}
            </span>
          </div>

          <div className="relative flex items-center gap-3">
            <button
              onClick={() => setShowNotifs(!showNotifs)}
              className="relative p-2 rounded-lg border border-slate-200 hover:bg-slate-50"
            >
              <Bell className="w-4 h-4 text-slate-600" />
              {unreadCount > 0 && (
                <span className="absolute -top-1 -right-1 w-4 h-4 rounded-full bg-teal-600 text-white text-[10px] flex items-center justify-center font-bold">
                  {unreadCount}
                </span>
              )}
            </button>
            {showNotifs && (
              <div className="absolute right-0 top-12 w-80 bg-white rounded-xl border border-slate-200 shadow-lg p-3 z-50 space-y-2 max-h-80 overflow-y-auto">
                <div className="flex justify-between items-center text-xs font-semibold text-slate-900">
                  <span>Notifications</span>
                  <button
                    onClick={async () => {
                      await hcFetch('/clinic/notifications/read', { method: 'POST', body: {} });
                      setNotifications((n) => n.map((x) => ({ ...x, status: 'read' })));
                    }}
                    className="text-teal-700 hover:underline font-normal"
                  >
                    Mark all read
                  </button>
                </div>
                {notifications.length === 0 ? (
                  <div className="text-xs text-slate-400 py-4 text-center">No notifications yet.</div>
                ) : (
                  notifications.slice(0, 12).map((n) => (
                    <div key={n.id} className="p-2 rounded-lg bg-slate-50 text-xs">
                      <div className="font-semibold text-slate-800">{n.title}</div>
                      <div className="text-slate-600 mt-0.5">{n.message}</div>
                    </div>
                  ))
                )}
              </div>
            )}
          </div>
        </header>

        <main className="flex-1 p-4 lg:p-8 max-w-7xl w-full mx-auto">
          {activeNav === 'super_admin' && <SuperAdminPanel onNavigate={onNavigate} />}

          {(activeNav === 'overview' || activeNav === 'appointments' || activeNav === 'live_queue') && (
            <OverviewAndQueue
              user={user}
              clinicInfo={clinicInfo}
              mode={activeNav}
              onOpenPatient={(patientId) => {
                setSelectedPatientId(patientId);
                setActiveNav('medical_records');
              }}
            />
          )}

          {(activeNav === 'patients' || activeNav === 'medical_records') && (
            <PatientsAndRecords
              user={user}
              initialPatientId={selectedPatientId}
              onNavigate={onNavigate}
            />
          )}

          {['visit_packs', 'diagnostics', 'billing', 'inventory', 'procurement', 'staff', 'timetable', 'tasks', 'reports', 'settings'].includes(activeNav) && (
            <OperationsModules
              activeModule={activeNav}
              user={user}
              clinicInfo={clinicInfo}
              onNavigate={onNavigate}
            />
          )}
        </main>
      </div>
    </div>
  );
}
