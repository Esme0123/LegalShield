'use strict'

const express = require('express')

const { Router } = express
const controller = require('../controllers/riskController')
const { authenticate } = require('../middlewares/authMiddleware')
const { checkPermission } = require('../middlewares/rbacMiddleware')
const { asyncHandler } = require('../utils/helpers')

const router = Router()

router.use(authenticate)

// Punto 15 · analisis de riesgos. La matriz RBAC reserva RISK_ASSESS al rol OSI
// (modificar la evaluacion de riesgo), de modo que la lectura y la escritura
// quedan bajo la misma capacidad.
router.get('/', checkPermission('RISK_ASSESS'), asyncHandler(controller.listRisks))
router.post('/', checkPermission('RISK_ASSESS'), asyncHandler(controller.createRisk))
router.put('/:id', checkPermission('RISK_ASSESS'), asyncHandler(controller.updateRisk))
router.delete('/:id', checkPermission('RISK_ASSESS'), asyncHandler(controller.deleteRisk))

module.exports = router
