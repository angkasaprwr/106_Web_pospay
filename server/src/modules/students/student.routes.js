const { Router } = require('express');
const controller = require('./student.controller');
const { validate } = require('../../middlewares/validate.middleware');
const { authenticate, authorize } = require('../../middlewares/auth.middleware');
const { excelUploader } = require('../../middlewares/upload.middleware');
const {
  createStudentSchema,
  updateStudentSchema,
  listStudentSchema,
  lookupNisnSchema,
  resetPasswordSchema,
} = require('./student.validation');

const router = Router();

router.use(authenticate, authorize('BENDAHARA'));

router.get('/next-nis', controller.nextNis);
router.get('/lookup/nisn', validate({ query: lookupNisnSchema }), controller.lookupByNisn);
router.get('/', validate({ query: listStudentSchema }), controller.list);
router.post('/', validate({ body: createStudentSchema }), controller.create);
// Import Excel (multipart/form-data, field name "file")
router.post('/import', excelUploader(10).single('file'), controller.importStudents);
// Download template Excel (.xlsx)
router.get('/template', controller.downloadTemplate);
router.get('/:id', controller.detail);
router.patch('/:id', validate({ body: updateStudentSchema }), controller.update);
router.delete('/:id', controller.remove);
router.post('/:id/reset-password', validate({ body: resetPasswordSchema }), controller.resetPassword);
router.post('/:id/toggle-account', controller.toggleAccount);

module.exports = router;
