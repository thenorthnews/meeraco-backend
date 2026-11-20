import express from 'express';
import {
  getFollowUps,
  getFollowUpCounts,
  getFollowUpById,
  createFollowUp,
  updateFollowUp,
  completeFollowUp,
  deleteFollowUp
} from './followUp.controller.js';

const router = express.Router();

router.get('/counts', getFollowUpCounts);

router.route('/')
  .get(getFollowUps)
  .post(createFollowUp);

router.route('/:id')
  .get(getFollowUpById)
  .put(updateFollowUp)
  .delete(deleteFollowUp);

router.route('/:id/complete')
  .patch(completeFollowUp);

export default router;
