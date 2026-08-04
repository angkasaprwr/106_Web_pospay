import { createContext, useContext, useEffect, useState, useCallback } from 'react';
import { api, setAuthSession, clearAuthSession, getToken, getRefreshToken } from '../lib/api';

const AuthContext = createContext();
const isDev = import.meta.env.DEV;

function debugAuth(message, detail = {}) {
  if (isDev) console.debug(`[AuthContext] ${message}`, detail);
}

function sessionUserHint() {
  try {
    const encoded = getToken().split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
    const payload = JSON.parse(atob(encoded.padEnd(Math.ceil(encoded.length / 4) * 4, '=')));
    return payload.role === 'SISWA' ? { id: payload.sub, role: payload.role, username: payload.username } : null;
  } catch {
    return null;
  }
}

export function AuthProvider({ children }) {
  const [user, setUser] = useState(null);
  const [loading, setLoading] = useState(true);

  const loadProfile = useCallback(async () => {
    if (!getToken()) {
      debugAuth('sesi tidak ditemukan');
      setLoading(false);
      return;
    }
    if (!getRefreshToken()) {
      debugAuth('sesi tidak lengkap: refresh token tidak ditemukan');
      clearAuthSession();
      setUser(null);
      setLoading(false);
      return;
    }
    try {
      const { data } = await api.get('/auth/me');
      if (data.data.role !== 'SISWA') {
        debugAuth('sesi ditolak: role bukan SISWA', { role: data.data.role });
        clearAuthSession();
        setUser(null);
        return;
      }
      debugAuth('sesi tervalidasi', { role: data.data.role });
      setUser(data.data);
    } catch (error) {
      const status = error.response?.status;
      // Hanya 401 yang membuktikan access token tidak lagi valid. Error 403,
      // jaringan, atau server tidak boleh menghapus sesi pengguna.
      if (status === 401) {
        debugAuth('sesi kedaluwarsa/tidak valid', { status });
        clearAuthSession();
        setUser(null);
      } else {
        debugAuth('validasi sesi tertunda; sesi dipertahankan', { status: status || 'network' });
        // Backend tetap menjadi otoritas untuk setiap API. Hint ini hanya
        // mencegah Protected Route membuang pengguna ke Login saat jaringan
        // sementara gagal memverifikasi sesi yang masih tersimpan.
        setUser((current) => current || sessionUserHint());
      }
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { loadProfile(); }, [loadProfile]);

  const login = async (username, password) => {
    const { data } = await api.post('/auth/login', { username: String(username || '').trim(), password });
    if (data.data.user.role !== 'SISWA') {
      throw new Error('Akun ini bukan akun siswa.');
    }
    setAuthSession({ accessToken: data.data.accessToken, refreshToken: data.data.refreshToken });
    setUser(data.data.user);
    return data.data.user;
  };

  const logout = async () => {
    const refreshToken = getRefreshToken();
    try { await api.post('/auth/logout', refreshToken ? { refreshToken } : {}); } catch { /* ignore */ }
    clearAuthSession();
    setUser(null);
  };

  const updateUser = (patch) => setUser((u) => ({ ...u, ...patch }));

  return (
    <AuthContext.Provider value={{ user, loading, login, logout, updateUser, reload: loadProfile }}>
      {children}
    </AuthContext.Provider>
  );
}

export const useAuth = () => useContext(AuthContext);
