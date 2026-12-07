import { Server } from 'socket.io';
import jwt from 'jsonwebtoken';
import { User } from '../models/index.js';
import { isOriginAllowed } from '../config/cors.js';

let io = null;

/**
 * Initialize Socket.IO with HTTP Server
 */
export const initSocket = (httpServer) => {
  io = new Server(httpServer, {
    cors: {
      origin: (origin, callback) => {
        if (isOriginAllowed(origin)) return callback(null, true);
        return callback(new Error('CORS policy: Origin not allowed'), false);
      },
      credentials: true,
      methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE']
    },
    transports: ['polling', 'websocket'],
    pingTimeout: 60000,
    pingInterval: 25000
  });

  const joinUserRooms = (socket, { userId, roleId, roleName, branchId } = {}) => {
    if (userId) {
      socket.join(`user:${userId}`);
      socket.data.userId = String(userId);
    }
    if (roleId) socket.join(`role:${roleId}`);
    if (roleName) socket.join(`role_name:${String(roleName).trim().toLowerCase()}`);
    if (branchId) socket.join(`branch:${branchId}`);
    socket.join('broadcast');
  };

  io.on('connection', async (socket) => {
    const query = socket.handshake.query || {};
    const auth = socket.handshake.auth || {};
    const headerAuth = socket.handshake.headers?.authorization || '';
    const rawToken = auth.token || query.token || (headerAuth.startsWith('Bearer ') ? headerAuth.slice(7) : '');

    let userId = auth.userId || query.userId;
    let roleId = auth.roleId || query.roleId;
    let roleName = auth.roleName || query.roleName;
    let branchId = auth.branchId || query.branchId;

    if (rawToken && rawToken !== 'null' && rawToken !== 'undefined') {
      try {
        const secret = process.env.JWT_SECRET || 'meeraco-crm-super-secret-key-2026';
        const decoded = jwt.verify(rawToken, secret);
        const decodedId = decoded?.userId || decoded?.id;
        if (decodedId) {
          const dbUser = await User.findById(decodedId).select('roleId branchId role').populate('roleId', 'name').lean();
          userId = decodedId.toString();
          roleId = dbUser?.roleId?._id?.toString() || dbUser?.roleId?.toString() || roleId;
          roleName = dbUser?.roleId?.name || dbUser?.role || decoded?.role || roleName;
          branchId = dbUser?.branchId?.toString() || decoded?.branchId || branchId;
          socket.data.authenticatedByToken = true;
        }
      } catch {
        // Fallback to handshake metadata if token is invalid/expired
      }
    }

    joinUserRooms(socket, { userId, roleId, roleName, branchId });

    console.log(`🔌 Socket connected: ${socket.id} (User: ${userId || 'guest'}, Role: ${roleName || roleId || 'none'}, Transport: ${socket.conn?.transport?.name || 'unknown'})`);

    socket.conn?.on('upgrade', (transport) => {
      console.log(`⬆️ [Socket] Transport upgraded: socket=${socket.id} transport=${transport?.name}`);
    });

    socket.conn?.on('close', (reason) => {
      console.log(`🔻 [Socket] Engine closed: socket=${socket.id} user=${socket.data?.userId || userId || 'guest'} reason=${reason}`);
    });

    // Dynamic join event (fallback when client did not connect with JWT)
    socket.on('join_rooms', (data = {}) => {
      if (socket.data.authenticatedByToken) return;
      joinUserRooms(socket, data);
      console.log(`🔌 [Socket] join_rooms: socket=${socket.id} user=${data.userId || 'none'} role=${data.roleName || data.roleId || 'none'} branch=${data.branchId || 'none'}`);
    });

    // Real-time Lead Stage Live Sync across sales team
    socket.on('lead:stage_changed', (data) => {
      socket.broadcast.emit('lead:stage_changed', data);
      if (data?.lead) socket.broadcast.emit('lead:updated', data.lead);
    });

    // Real-time Quotation Workflow Live Sync (Sales Executive <-> Sales Manager)
    socket.on('quotation:status_changed', (data) => {
      socket.broadcast.emit('quotation:status_changed', data);
      if (data?.quote) socket.broadcast.emit('quotation:updated', data.quote);
    });

    socket.on('error', (err) => {
      console.error(`❌ [Socket] Error: socket=${socket.id} user=${socket.data?.userId || userId || 'guest'} err=${err?.message || err}`);
    });

    socket.on('disconnect', (reason) => {
      console.log(`🔌 [Socket] Disconnected: socket=${socket.id} user=${socket.data?.userId || userId || 'guest'} reason=${reason}`);
    });
  });

  console.log('⚡ Socket.IO initialized successfully');
  return io;
};


export const getIO = () => io;

export const emitRolePermissionsUpdated = (role) => {
  if (!io || !role) return;
  const roleId = String(role.id || role._id || '');
  const roleName = (role.name || '').trim().toLowerCase();

  const payload = {
    id: roleId,
    _id: roleId,
    name: role.name,
    simplifiedPermissions: role.simplifiedPermissions || {},
    permissionsList: role.permissionsList || [],
    matrix: role.matrix || {},
    updatedAt: new Date().toISOString()
  };

  // Broadcast to all clients and specific role channels
  io.emit('role:permissions_updated', payload);
  if (roleId) io.to(`role:${roleId}`).emit('role:permissions_updated', payload);
  if (roleName) io.to(`role_name:${roleName}`).emit('role:permissions_updated', payload);

  console.log(`📢 [Socket] Broadcasted role:permissions_updated for '${role.name}'`);
};

/**
 * Emit Lead Events
 */
export const emitLeadCreated = (lead) => {
  if (!io || !lead) return;
  io.emit('lead:created', lead);
  if (lead.branchId) io.to(`branch:${lead.branchId}`).emit('lead:created', lead);
  if (lead.assignedToId) io.to(`user:${lead.assignedToId}`).emit('lead:assigned', lead);
};

export const emitLeadUpdated = (lead) => {
  if (!io || !lead) return;
  io.emit('lead:updated', lead);
  if (lead.branchId) io.to(`branch:${lead.branchId}`).emit('lead:updated', lead);
  if (lead.assignedToId) io.to(`user:${lead.assignedToId}`).emit('lead:assigned', lead);
};

/**
 * Emit Customer Created
 */
export const emitCustomerCreated = (customer) => {
  if (!io || !customer) return;
  io.emit('customer:created', customer);
};

/**
 * Emit Customer Updated
 */
export const emitCustomerUpdated = (customer) => {
  if (!io || !customer) return;
  io.emit('customer:updated', customer);
};

/**
 * Emit Customer Deleted
 */
export const emitCustomerDeleted = (customerId) => {
  if (!io || !customerId) return;
  io.emit('customer:deleted', customerId);
};

