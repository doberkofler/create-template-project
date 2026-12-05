/* eslint-disable react/jsx-max-depth */
import {useMemo, type ReactNode} from 'react';
import {BrowserRouter, Routes, Route, Navigate} from 'react-router-dom';
import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
import {createAppTRPCClient, TRPCProvider} from './trpc.js';
import {AuthProvider} from './contexts/AuthContext.js';
import {ProtectedRoute} from './components/ProtectedRoute.js';
import {Login} from './pages/Login.js';
import {Dashboard} from './pages/Dashboard.js';
import {CssBaseline, ThemeProvider, createTheme} from '@mui/material';

const theme = createTheme();

export const App = (): ReactNode => {
	const queryClient = useMemo(() => new QueryClient(), []);
	const trpcClient = useMemo(() => createAppTRPCClient(), []);

	return (
		<QueryClientProvider client={queryClient}>
			<TRPCProvider trpcClient={trpcClient} queryClient={queryClient}>
				<ThemeProvider theme={theme}>
					<CssBaseline />
					<AuthProvider>
						<BrowserRouter>
							<Routes>
								<Route path="/login" element={<Login />} />
								<Route element={<ProtectedRoute />}>
									<Route path="/dashboard" element={<Dashboard />} />
								</Route>
								<Route path="*" element={<Navigate to="/dashboard" replace />} />
							</Routes>
						</BrowserRouter>
					</AuthProvider>
				</ThemeProvider>
			</TRPCProvider>
		</QueryClientProvider>
	);
};
