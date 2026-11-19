import mongoose from 'mongoose';

const sanitizeObjectId = v => (v && /^[0-9a-fA-F]{24}$/.test(String(v?._id || v?.id || v))) ? v : null;

const taskSchema = new mongoose.Schema({
  leadId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Lead',
    default: null,
    set: sanitizeObjectId
  },
  customerId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Customer',
    default: null,
    set: sanitizeObjectId
  },
  ownerId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    default: null,
    set: sanitizeObjectId
  },
  createdById: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    default: null,
    set: sanitizeObjectId
  },
  type: {
    type: String,
    enum: ['Call', 'Visit', 'Meeting', 'Email', 'Follow-up', 'Other'],
    default: 'Call'
  },
  title: {
    type: String,
    required: [true, 'Task title is required'],
    trim: true
  },
  notes: {
    type: String,
    default: '',
    trim: true
  },
  dueAt: {
    type: Date,
    required: [true, 'Follow-up date & time is required']
  },
  doneAt: {
    type: Date,
    default: null
  },
  outcome: {
    type: String,
    default: '',
    trim: true
  },
  status: {
    type: String,
    enum: ['Pending', 'Completed', 'Overdue', 'Cancelled'],
    default: 'Pending'
  }
}, {
  timestamps: true
});

taskSchema.index({ leadId: 1, dueAt: 1 });
taskSchema.index({ customerId: 1 });
taskSchema.index({ ownerId: 1, dueAt: 1 });
taskSchema.index({ status: 1 });

const Task = mongoose.models.Task || mongoose.model('Task', taskSchema);

export default Task;
export { Task };
