import { NextRequest, NextResponse } from 'next/server';
import { getRegistroForAuth } from '@/lib/db/registroPeritus';
import { allowAttempt, clearAttempts, clientIp } from '@/lib/auth/rateLimit';
import { comparePassword } from '@/lib/auth/passwords';
import { randomBytes, createHash } from 'crypto';
import { query } from '@/lib/db';
import { getExpertUserIdForRegistro } from '@/lib/db/registroPeritus';

export async function POST(request: NextRequest) {
  try {
    let body: { email?: string; password?: string; type?: string };
    try {
      body = await request.json();
    } catch {
      return NextResponse.json({ success: false, error: 'Cuerpo de la peticion invalido' }, { status: 400 });
    }
    const { email, password: rawPassword, type } = body;

    const password = rawPassword?.trim();

    if (!password) {
      return NextResponse.json({ success: false, error: 'Contrasena requerida' }, { status: 400 });
    }

    if (type !== 'portal') {
      return NextResponse.json({ success: false, error: 'Tipo de login invalido' }, { status: 400 });
    }

    if (!email) {
      return NextResponse.json({ success: false, error: 'Email requerido' }, { status: 400 });
    }

    const correo = email.trim().toLowerCase();
    if (!allowAttempt(`login:${correo}`, 8, 15 * 60 * 1000) || !allowAttempt(`loginip:${clientIp(request)}`, 32, 15 * 60 * 1000)) {
      return NextResponse.json({ success: false, error: 'Demasiados intentos. Espera unos minutos.' }, { status: 429 });
    }
    const perito = await getRegistroForAuth(correo);

    if (!perito) {
      return NextResponse.json({ success: false, error: 'Email o contrasena incorrectos' }, { status: 401 });
    }

    if (!perito.contrasenaHash) {
      return NextResponse.json(
        { success: false, error: 'Cuenta sin contrasena configurada. Contacte soporte.' },
        { status: 401 }
      );
    }

    const validPassword = await comparePassword(password, perito.contrasenaHash);
    if (!validPassword) {
      return NextResponse.json({ success: false, error: 'Email o contrasena incorrectos' }, { status: 401 });
    }

    // Un solo perito, un solo panel: tras validar la contraseña elegida en el registro, se entrega un
    // código de un solo uso (60 s) con el que CNP abre la sesión y lleva al perito a su Panel.
    clearAttempts(`login:${correo}`);
    const userId = await getExpertUserIdForRegistro(perito.id);
    if (!userId) {
      return NextResponse.json(
        { success: false, error: 'Tu cuenta aún no está habilitada en la plataforma. Contacta a soporte.' },
        { status: 403 }
      );
    }
    const code = randomBytes(32).toString('base64url');
    await query(
      `INSERT INTO login_handoff (code_hash, user_id, expires_at) VALUES ($1, $2, now() + interval '60 seconds')`,
      [createHash('sha256').update(code).digest('hex'), userId],
    );
    const cnpUrl = (process.env.CNP_APP_URL || 'https://cnp.com.co').replace(/\/$/, '');
    const response = NextResponse.json({
      success: true,
      data: { redirect: `${cnpUrl}/api/auth/handoff?code=${code}`, displayName: perito.nombreApellido },
    });

    return response;
  } catch (err) {
    console.error('[auth/login] Error no capturado:', err);
    return NextResponse.json({ success: false, error: 'Error interno del servidor' }, { status: 500 });
  }
}
