// // const bcrypt = require("bcrypt");

// // (async () => {
// //   const hash = await bcrypt.hash("refaccionesiemco", 10);
// //   console.log(hash);
// // })();

// // SELECT crypt('Iemcoservicio', gen_salt('bf', 10));

// INSERT INTO usuarios (nombre, email, password, rol, activo)
// VALUES 
// (
//   'Refacciones',
//   'refacciones@iemco.com',
//   crypt('refaccionesiemco', gen_salt('bf', 10)),
// //   'admin',
//   true
// ),
// (
//   'Mantenimiento',
//   'mantenimiento@iemco.com',
//   crypt('mantenimientoiemco', gen_salt('bf', 10)),
//   'mantenimiento',
//   true
// ),
// (
//   'Iemco',
//   'Iemco@servicio.com',
//   crypt('Iemcoservicio', gen_salt('bf', 10)),
//   'personal',
//   true
// );
//  codgios de verificacion en vercel por si pierdo el celular
// eafa1d14-b50d5e20
// 8736dff7-2a92f36b
// 4f620928-d16ed18e
// db4e121a-41a89b1e
// f47afebc-1b2b9ac9
// f1bbec8a-c6a60c31

// INSERT INTO usuarios (nombre, email, password, rol, activo)
//  VALUES 
//  (
//    'Refacciones',
//    'refaccionesaux@iemco.com',
//    crypt('refaccionesaux', gen_salt('bf', 10)),
//     'admin',
//    true
//  );