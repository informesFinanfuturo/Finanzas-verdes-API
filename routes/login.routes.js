// routes/user.routes.js
const express = require('express');
const router = express.Router();
const {
  loginUser,
  logoutUser,
} = require('../controllers/login.controller');

// POST /api/user
router.post('/login', loginUser);
router.post('/logout', logoutUser);

const auth = require('../middleware/auth');
const mfa = require('../controllers/mfa.controller');
router.get('/mfa/status', auth, mfa.status);
router.post('/mfa/start', auth, mfa.start);
router.post('/mfa/confirm', auth, mfa.confirm);
router.post('/mfa/disable', auth, mfa.disable);

module.exports = router;
