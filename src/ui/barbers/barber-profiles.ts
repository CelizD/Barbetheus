export interface BarberPortfolioCut {
  readonly id: string;
  readonly title: string;
  readonly styleTag: string;
  readonly finishNote: string;
  readonly accent: string;
  readonly imageUrl?: string;
}

export interface BarberReview {
  readonly id: string;
  readonly authorName: string;
  readonly rating: 1 | 2 | 3 | 4 | 5;
  readonly comment: string;
  readonly serviceName: string;
  readonly dateLabel: string;
}

export interface BarberProfile {
  readonly id: string;
  readonly name: string;
  readonly chairLabel: string;
  readonly avatarInitials: string;
  readonly avatarAccent: string;
  readonly photoUrl?: string;
  readonly specialization: string;
  readonly experienceYears: number;
  readonly bio: string;
  readonly characteristics: readonly string[];
  readonly portfolio: readonly BarberPortfolioCut[];
  readonly reviews: readonly BarberReview[];
}

export interface RankedBarber extends BarberProfile {
  readonly rank: number;
  readonly averageRating: number;
  readonly reviewCount: number;
}

export const INITIAL_BARBER_PROFILES: readonly BarberProfile[] = [
  {
    id: 'barber-mateo',
    name: 'Mateo R.',
    chairLabel: 'Silla 1',
    avatarInitials: 'MR',
    avatarAccent: '#0f172a',
    specialization: 'Fade clásico & navaja tradicional',
    experienceYears: 8,
    bio: 'Especialista en cortes de precisión, degradados limpios y perfilado clásico a navaja.',
    characteristics: [
      '8 años de experiencia',
      'Navaja tradicional',
      'Degradados medios y bajos',
      'Asesoría de estilo',
    ],
    portfolio: [
      {
        id: 'pf-m1',
        title: 'Mid Fade + Línea Clásica',
        styleTag: 'Fade Medio',
        finishNote: 'Acabado a navaja + pomada mate',
        accent: '#0f172a',
      },
      {
        id: 'pf-m2',
        title: 'Corte Ejecutivo a Tijera',
        styleTag: 'Clásico',
        finishNote: 'Volumen natural + contornos limpios',
        accent: '#1e293b',
      },
      {
        id: 'pf-m3',
        title: 'Taper Fade + Barba Corta',
        styleTag: 'Taper',
        finishNote: 'Transición suave en patillas',
        accent: '#334155',
      },
    ],
    reviews: [
      {
        id: 'rev-1',
        authorName: 'Diego Morales',
        rating: 5,
        comment: 'Excelente pulso con la navaja y siempre puntual. El mejor fade de la zona.',
        serviceName: 'Corte Clásico + Navaja',
        dateLabel: 'Hace 2 días',
      },
      {
        id: 'rev-2',
        authorName: 'Fernando Aguilar',
        rating: 5,
        comment: 'Muy atento al detalle, recuerda exactamente cómo me gusta el acabado.',
        serviceName: 'Ritual Completo',
        dateLabel: 'Hace 5 días',
      },
      {
        id: 'rev-3',
        authorName: 'Sebastián Ortiz',
        rating: 5,
        comment: 'Primera vez que vengo y salí encantado con el corte.',
        serviceName: 'Skin Fade / Degradado',
        dateLabel: 'Hace 1 semana',
      },
    ],
  },
  {
    id: 'barber-sofia',
    name: 'Sofía G.',
    chairLabel: 'Silla 3',
    avatarInitials: 'SG',
    avatarAccent: '#1d4ed8',
    specialization: 'Skin Fade, texturizado & diseño moderno',
    experienceYears: 6,
    bio: 'Experta en estilos modernos, texturizado a tijera y degradados a cero con acabado limpio.',
    characteristics: [
      '6 años de experiencia',
      'Skin Fade a cero',
      'Texturizado a tijera',
      'Cabello rizado y lacio',
    ],
    portfolio: [
      {
        id: 'pf-s1',
        title: 'High Skin Fade + Crop',
        styleTag: 'Skin Fade',
        finishNote: 'Textura francesa con polvo de volumen',
        accent: '#1d4ed8',
      },
      {
        id: 'pf-s2',
        title: 'Burst Fade Moderno',
        styleTag: 'Diseño',
        finishNote: 'Contorno curvo definido a cero',
        accent: '#2563eb',
      },
      {
        id: 'pf-s3',
        title: 'Texturizado en Cabello Rizado',
        styleTag: 'Rizado',
        finishNote: 'Definición ligera sin frizz',
        accent: '#1e40af',
      },
    ],
    reviews: [
      {
        id: 'rev-4',
        authorName: 'Ricardo Mendoza',
        rating: 5,
        comment: 'Increíble técnica en skin fade, el degradado queda impecable.',
        serviceName: 'Skin Fade / Degradado',
        dateLabel: 'Ayer',
      },
      {
        id: 'rev-5',
        authorName: 'Héctor Lozano',
        rating: 5,
        comment: 'Me recomendó un estilo que me queda muchísimo mejor. Súper profesional.',
        serviceName: 'Corte Clásico + Navaja',
        dateLabel: 'Hace 4 días',
      },
      {
        id: 'rev-6',
        authorName: 'Andrés Castellanos',
        rating: 4,
        comment: 'Gran corte y muy buena conversación, volveré seguro.',
        serviceName: 'Skin Fade / Degradado',
        dateLabel: 'Hace 1 semana',
      },
    ],
  },
  {
    id: 'barber-carlos',
    name: 'Carlos V.',
    chairLabel: 'Silla 2',
    avatarInitials: 'CV',
    avatarAccent: '#0f766e',
    specialization: 'Barba, ritual de toalla caliente & tijera',
    experienceYears: 5,
    bio: 'Enfocado en cuidado integral de barba, perfilado simétrico y rituales relajantes con toalla caliente.',
    characteristics: [
      '5 años de experiencia',
      'Especialista en barba',
      'Ritual toalla caliente',
      'Corte ejecutivo a tijera',
    ],
    portfolio: [
      {
        id: 'pf-c1',
        title: 'Perfilado de Barba Simétrico',
        styleTag: 'Barba',
        finishNote: 'Toalla caliente + aceite de cedro',
        accent: '#0f766e',
      },
      {
        id: 'pf-c2',
        title: 'Ritual Completo Clásico',
        styleTag: 'Ritual',
        finishNote: 'Corte + barba + vapor facial',
        accent: '#115e59',
      },
      {
        id: 'pf-c3',
        title: 'Slick Back a Tijera',
        styleTag: 'Tijera',
        finishNote: 'Peinado hacia atrás con brillo medio',
        accent: '#134e4a',
      },
    ],
    reviews: [
      {
        id: 'rev-7',
        authorName: 'Alejandro Silva',
        rating: 5,
        comment: 'El ritual de toalla caliente y perfilado de barba es otro nivel.',
        serviceName: 'Perfilado de Barba + Toalla',
        dateLabel: 'Hace 3 días',
      },
      {
        id: 'rev-8',
        authorName: 'Emilio Navarro',
        rating: 4,
        comment: 'Muy buen corte ejecutivo a tijera, trato amable y rápido.',
        serviceName: 'Corte Clásico + Navaja',
        dateLabel: 'Hace 6 días',
      },
    ],
  },
];

export function computeBarberStats(profile: BarberProfile): {
  readonly averageRating: number;
  readonly reviewCount: number;
} {
  const reviewCount = profile.reviews.length;
  if (reviewCount === 0) {
    return { averageRating: 0, reviewCount: 0 };
  }
  const sum = profile.reviews.reduce((acc, r) => acc + r.rating, 0);
  const averageRating = Math.round((sum / reviewCount) * 10) / 10;
  return { averageRating, reviewCount };
}

export function computeBarberRanking(profiles: readonly BarberProfile[]): readonly RankedBarber[] {
  const enriched = profiles.map((profile) => {
    const { averageRating, reviewCount } = computeBarberStats(profile);
    return { ...profile, averageRating, reviewCount };
  });

  enriched.sort((a, b) => {
    if (b.averageRating !== a.averageRating) {
      return b.averageRating - a.averageRating;
    }
    if (b.reviewCount !== a.reviewCount) {
      return b.reviewCount - a.reviewCount;
    }
    return a.name.localeCompare(b.name);
  });

  return enriched.map((item, idx) => ({
    ...item,
    rank: idx + 1,
  }));
}

export function formatStars(rating: number): string {
  const full = Math.max(0, Math.min(5, Math.round(rating)));
  return `${'★'.repeat(full)}${'☆'.repeat(5 - full)}`;
}
