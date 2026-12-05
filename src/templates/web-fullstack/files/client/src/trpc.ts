/* eslint-disable import/no-relative-parent-imports */
import {createTRPCClient, httpBatchLink, routerType, type TRPCClient} from '@trpc/client';
import {createTRPCContext} from '@trpc/tanstack-react-query';
import {type AppRouter} from '../../server/src/routers/_app.js';

export const {TRPCProvider, useTRPC} = createTRPCContext({router: routerType<AppRouter>()});

export const createAppTRPCClient = (): TRPCClient<AppRouter> =>
	createTRPCClient({
		router: routerType<AppRouter>(),
		links: [
			httpBatchLink({
				url: 'http://localhost:3001/trpc',
				headers: () => {
					const token = localStorage.getItem('token');
					return token !== null && token !== '' ? {Authorization: `Bearer ${token}`} : {};
				},
			}),
		],
	});
